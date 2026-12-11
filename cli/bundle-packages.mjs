// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// `decklight bundle`: the design systems (SPEC DESIGN_SYSTEMS) and fonts (SPEC
// FONTS) a deck uses. Like marked themes they are resolved from this machine's
// checkouts now, carried as bytes and never linked. Merged, every module's
// count — once per name and version; one name at two versions has no single
// right answer, so it is refused.

import { makeFail } from './util.mjs';
import { firstExecutableScript } from './runtime-link.mjs';
import { markedSources } from './theme-refs.mjs';
import { bundleDesignSystem, designSystemRefs, packageVerdict, resolveDesignSystemRef } from './design-system-refs.mjs';
import { bundleFont, fontRefs, fontVerdict, resolveFontRef } from './font-refs.mjs';
import { MarketplaceError } from './marketplace.mjs';

const fail = makeFail('bundle');

/**
 * The design systems the decks use, each once.
 * @param {{ label: string, html: string }[]} decks
 * @returns {{ systems: { ref: string, name: string, version: string, marketplace: string, block: any }[], systemsLeftOut: { ref: string, why: string }[] }}
 */
export function collectDesignSystems(decks, allowMissing, notices) {
  const systems = [];
  const systemsLeftOut = [];
  const byName = new Map();
  for (const d of decks) {
    const from = markedSources(d.html);
    for (const ref of designSystemRefs(d.html)) {
      const r = resolveDesignSystemRef(ref, undefined, { source: from[ref.marketplace] ?? null });
      const verdict = r.dir ? packageVerdict(r.dir) : null;
      // a package that is HERE but broken is its author's bug, never papered over
      if (verdict && !verdict.ok) fail(`the deck uses the design system ${ref.ref}, and ${verdict.why}`);
      const why = r.missing;
      if (why) {
        if (!allowMissing) {
          fail(`the deck uses the design system ${ref.ref}, and this machine cannot read it — ${why}
`
            + '  (--allow-missing-design-systems bundles without it: its slides render plainly)');
        }
        if (!systemsLeftOut.some((x) => x.ref === ref.ref)) systemsLeftOut.push({ ref: ref.ref, why });
        continue;
      }
      const version = String(verdict.manifest.version ?? '');
      const seen = byName.get(ref.name);
      if (seen) {
        if (seen.version !== version) {
          fail(`two modules use the design system "${ref.name}" at different versions — ${seen.label} has ${seen.version}, ${d.label} has ${version}; one file can carry one`);
        }
        continue;
      }
      let block;
      try { block = bundleDesignSystem(r, verdict); } catch (e) {
        if (e instanceof MarketplaceError) fail(`the design system ${ref.ref}: ${e.message}`);
        throw e;
      }
      byName.set(ref.name, { version, label: d.label });
      systems.push({ ref: ref.ref, name: ref.name, version, marketplace: ref.marketplace, block });
      for (const url of block.external) notices.push(`design system ${ref.ref}: url(${url}) stays external — it will not show offline`);
    }
  }
  for (const x of systemsLeftOut) notices.push(`design system ${x.ref} not carried — ${x.why}; the slides that use it render plainly`);
  return { systems, systemsLeftOut };
}

/**
 * The fonts the decks use, each once; a font here but broken is refused
 * whatever the flag.
 * @param {{ label: string, html: string }[]} decks
 * @returns {{ fonts: { ref: string, name: string, version: string, marketplace: string, family: string, block: any }[], fontsLeftOut: { ref: string, why: string }[] }}
 */
export function collectFonts(decks, allowMissing, notices) {
  const fonts = [];
  const fontsLeftOut = [];
  const byName = new Map();
  for (const d of decks) {
    const from = markedSources(d.html);
    for (const ref of fontRefs(d.html)) {
      const r = resolveFontRef(ref, undefined, { source: from[ref.marketplace] ?? null });
      const verdict = r.dir ? fontVerdict(r.dir) : null;
      if (verdict && !verdict.ok) fail(`the deck uses the font ${ref.ref}, and ${verdict.why}`);
      if (r.missing) {
        if (!allowMissing) {
          fail(`the deck uses the font ${ref.ref}, and this machine cannot read it — ${r.missing}\n`
            + '  (--allow-missing-fonts bundles without it: the theme\'s own font stack shows instead)');
        }
        if (!fontsLeftOut.some((x) => x.ref === ref.ref)) fontsLeftOut.push({ ref: ref.ref, why: r.missing });
        continue;
      }
      const version = String(verdict.manifest.version ?? '');
      const seen = byName.get(ref.name);
      if (seen) {
        if (seen.version !== version) fail(`two modules use the font "${ref.name}" at different versions — ${seen.label} has ${seen.version}, ${d.label} has ${version}; one file can carry one`);
        continue;
      }
      byName.set(ref.name, { version, label: d.label });
      fonts.push({ ref: ref.ref, name: ref.name, version, marketplace: ref.marketplace, family: verdict.manifest.family, block: bundleFont(r, verdict) });
    }
  }
  for (const x of fontsLeftOut) notices.push(`font ${x.ref} not carried — ${x.why}; the theme's own font stack shows instead`);
  return { fonts, fontsLeftOut };
}

/**
 * `before` at the end of <head> (after the themes, so the cascade is the one
 * the author saw), then `beforeRuntime` ahead of the first executable script
 * too: classic scripts execute mid-parse, so what the engine reads must be in
 * the document when it looks.
 */
function insertTwice(html, beforeRuntime, atHeadEnd) {
  const at = (withScript) => {
    const masked = html.replace(/<!--[\s\S]*?-->/g, (m) => ' '.repeat(m.length));
    const marks = [masked.search(/<\/head>/i), withScript ? firstExecutableScript(html) ?? -1 : -1].filter((i) => i !== -1);
    return marks.length ? Math.min(...marks) : 0;
  };
  const insert = (i, tags) => { html = `${html.slice(0, i)}${tags.join('\n')}\n${html.slice(i)}`; };
  insert(at(true), beforeRuntime);
  insert(at(false), atHeadEnd);
  return html;
}

/** The design systems' and fonts' blocks where every server links them: a system's stylesheet, then its meta and layouts; a font's @font-face, then its meta. */
export function insertPackages(html, systems, fonts) {
  if (systems.length) html = insertTwice(html, systems.flatMap((x) => x.block.tags.slice(1)), systems.map((x) => x.block.tags[0]));
  if (fonts.length) html = insertTwice(html, fonts.map((x) => x.block.tags[1]), fonts.map((x) => x.block.tags[0]));
  return html;
}

/** The summary's design systems line: name, version, the catalog it came from, what went in. Empty when there are none. */
export function designsLine(systems, systemsLeftOut) {
  if (!systems.length && !systemsLeftOut.length) return '';
  const parts = systems.map(({ name, version, marketplace, block }) => {
    const assets = block.assets ? `, ${block.assets} asset${block.assets === 1 ? '' : 's'} (${(block.bytes / 1024).toFixed(1)} KB)` : '';
    return `${name} ${version} (from ${marketplace}) — stylesheet${assets}, ${block.templates} template${block.templates === 1 ? '' : 's'}`;
  });
  for (const x of systemsLeftOut) parts.push(`${x.ref} — not carried`);
  return `  designs  ${parts.join(' · ')}\n`;
}

/** The summary's fonts line. Empty when there are none. */
export function fontsLine(fonts, fontsLeftOut) {
  if (!fonts.length && !fontsLeftOut.length) return '';
  const parts = fonts.map(({ name, version, marketplace, family, block }) =>
    `${name} ${version} (from ${marketplace}) — '${family}', ${block.faces} face${block.faces === 1 ? '' : 's'} (${(block.bytes / 1024).toFixed(1)} KB)`);
  for (const x of fontsLeftOut) parts.push(`${x.ref} — not carried`);
  return `  fonts    ${parts.join(' · ')}\n`;
}
