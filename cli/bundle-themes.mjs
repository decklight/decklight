// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// `decklight bundle`: the themes. Which link the deck plays with, which themes
// travel (`--themes`, `--theme`, the ones the deck marks), their inline blocks
// in place of the link, and the summary line that says what went in.

import fs from 'node:fs';
import path from 'node:path';
import { makeFail } from './util.mjs';
import { THEMES_DIR } from './pkg.mjs';
import { configBlock, configTheme } from './runtime-link.mjs';
import { addedThemeStyle, markedRefs, markedShipped, markedSources, resolveThemeRef, stillValid } from './theme-refs.mjs';
import { themeLink } from './bundle-refs.mjs';

const fail = makeFail('bundle');

// An imported deck whose theme was derived from the file's own palette embeds
// that one theme and nothing else (DECK_IMPORT): it has no link to flatten and
// no runtime yet, and the theme it has is the theme it keeps. An ADDED theme
// (`data-theme-added`, what `theme add` pasted in before 0.9.0) is not the
// deck's own: it is an extra over the base theme, and taking it for the base
// bundled a deck whose only theme was somebody else's.
const OWN_THEME_STYLE = /<style\b(?![^>]*\bdata-theme-added\b)[^>]*\bdata-theme\b/i;

/**
 * The theme the deck plays with: its link into `themes/`, read as a browser
 * reads the tag (#1095), or a theme of its own for a deck as data. Neither
 * fails, with the reason a reader can act on.
 * @returns {{ ownTheme: boolean, themeLinkTag: string | null, themeHref: string, linkedTheme: string | null }}
 */
export function findTheme(html, linked) {
  const themeLinkM = themeLink(html);
  const ownTheme = !themeLinkM && linked && OWN_THEME_STYLE.test(html);
  if (!themeLinkM && !ownTheme) {
    // A deck with its themes already INLINE is the common way to arrive here —
    // `decklight init` scaffolds one, and the README's own quick start goes
    // straight from init to bundle. Blaming a missing <link> sends that reader
    // looking for markup they were never supposed to have, when the honest
    // answer is that there is nothing left to flatten.
    const inlined = OWN_THEME_STYLE.test(html);
    fail(inlined
      ? 'this deck is already self-contained — its themes are inline <style data-theme> blocks.\n'
        + '  bundle is for a deck that REFERENCES dist/ and themes/ by URL; there is nothing here to flatten.\n'
        + '  to refresh its inlined runtime and themes instead: decklight upgrade <deck.html>'
      : 'no theme <link> (href matching themes/<name>.css) found in the deck');
  }
  const { tag: themeLinkTag = null, href: themeHref = 'themes/', name: linkedTheme = null } = themeLinkM ?? {};
  return { ownTheme, themeLinkTag, themeHref, linkedTheme };
}

/**
 * Where a theme's CSS is read from. A linked deck ships no themes/ beside
 * itself: what it links is answered by the installed package when served, and
 * inlined from there here (#517). A folder on disk wins, per theme and for the
 * `all` listing alike.
 */
export const themeFileIn = (themesDir, deckDir, inside) => (name) => {
  const own = path.join(themesDir, `${name}.css`);
  if (fs.existsSync(own)) return inside('the theme', path.relative(deckDir, own).split(path.sep).join('/') || own);
  const shipped = path.join(THEMES_DIR, `${name}.css`);
  return fs.existsSync(shipped) ? shipped : null;
};

/** The shipped themes `--themes` asks for, before marked and brand themes are weighed. */
export function requestedThemes({ html, ownTheme, themesSel, linkedTheme, themesDir }, notices) {
  if (ownTheme) {
    if (themesSel !== 'all' && themesSel !== 'current') notices.push('--themes ignored: the deck embeds a theme of its own, and that is the one it keeps');
    return [html.match(/<style\b(?![^>]*\bdata-theme-added\b)[^>]*\bdata-theme\s*=\s*["']([\w-]+)["']/i)?.[1] ?? 'own'];
  }
  if (themesSel === 'current') return [linkedTheme];
  if (themesSel === 'all') {
    return fs.readdirSync(fs.existsSync(themesDir) ? themesDir : THEMES_DIR).filter((f) => f.endsWith('.css'))
      .map((f) => f.replace(/\.css$/, '')).sort();
  }
  return themesSel.split(',').map((s) => s.trim()).filter(Boolean);
}

/**
 * The themes the deck MARKS travel with it: resolved from this machine's
 * marketplaces now, inlined, and never linked — a reference to a marketplace
 * means nothing to whoever opens the file (SPEC THEME_DISTRIBUTION).
 */
export function markedThemes(sourceHtml) {
  const markedFrom = markedSources(sourceHtml);
  return markedRefs(sourceHtml).map((r) => {
    const hit = resolveThemeRef(r, undefined, { source: markedFrom[r.marketplace] ?? null });
    if (!hit.file) fail(`the deck marks ${r.ref}, and this machine cannot read it — ${hit.missing}`);
    const valid = stillValid(hit.file);
    if (!valid.ok) fail(`the deck marks ${r.ref}, and ${valid.why}`);
    return hit;
  });
}

/**
 * The final list of inline themes and the one the file opens on. A marked or
 * brand name is not a file in themes/, so it leaves the shipped list; a marked
 * SHIPPED theme travels whatever `--themes` chose, because marking it is how
 * the author said so.
 */
export function settleThemes({ themeNames, openOn, ownTheme, linkedTheme, carried, sourceHtml }, notices) {
  let names = [...themeNames];
  if (openOn && !ownTheme && !carried(openOn) && !names.includes(openOn)) names.push(openOn);
  names = names.filter((n) => !carried(n));
  const markedShippedNames = markedShipped(sourceHtml).filter((n) => !names.includes(n));
  if (!ownTheme) names.push(...markedShippedNames);
  if (!names.length) fail('no themes selected');
  const activeTheme = openOn && names.includes(openOn) ? openOn
    : names.includes(linkedTheme) ? linkedTheme : names[0];
  if (!ownTheme && activeTheme !== linkedTheme && !openOn) {
    notices.push(`linked theme "${linkedTheme}" not in --themes list; "${activeTheme}" is active`);
  }
  return { themeNames: names, markedShippedNames, activeTheme };
}

const beforeHeadEnd = (html, blocks) => {
  const headEnd = html.search(/<\/head>/i);
  return headEnd === -1 ? `${blocks}\n${html}` : `${html.slice(0, headEnd)}${blocks}\n${html.slice(headEnd)}`;
};

/**
 * The theme link replaced by one `<style data-theme>` block per theme (the
 * inactive ones `media="not all"`), and the marked themes as added blocks.
 * @returns {{ html: string, ownThemeFiles: Set<string> }} `ownThemeFiles`: themes read from a themes/ folder beside the deck
 */
export function inlineThemes(html, { ownTheme, themeNames, activeTheme, themeLinkTag, markedShippedNames, marked, themeFile, themesDir }) {
  const ownThemeFiles = new Set();
  const themeBlocks = ownTheme ? null : themeNames.map((name) => {
    const cssPath = themeFile(name);
    if (!cssPath) fail(`theme not found: ${name} (${path.join(themesDir, `${name}.css`)}, and not shipped)`);
    if (cssPath.startsWith(themesDir)) ownThemeFiles.add(name);
    const css = fs.readFileSync(cssPath, 'utf8');
    const media = name === activeTheme ? '' : ' media="not all"';
    return `<style data-theme="${name}"${media}>\n${css}\n</style>`;
  }).join('\n');
  if (themeBlocks !== null) html = html.replace(themeLinkTag, themeBlocks);
  // A deck that keeps a theme of its own (DECK_IMPORT) carries marked shipped
  // themes as further inline blocks, off until picked.
  if (ownTheme && markedShippedNames.length) {
    const extra = markedShippedNames.map((name) => {
      const cssPath = themeFile(name);
      if (!cssPath) fail(`theme not found: ${name}`);
      return `<style data-theme="${name}" media="not all">\n${fs.readFileSync(cssPath, 'utf8')}\n</style>`;
    }).join('\n');
    html = beforeHeadEnd(html, extra);
  }
  if (marked.length) html = beforeHeadEnd(html, marked.map((r) => addedThemeStyle(r, fs.readFileSync(r.file, 'utf8'))).join('\n'));
  return { html, ownThemeFiles };
}

/**
 * The theme the bundle opens on is the configured one, and the runtime reads
 * it from the configuration block — so `--theme` is written THERE, which is
 * what makes a marked theme (an added block, not an inline one) the one a
 * double-clicked file opens on.
 */
export function openOnConfig(html, openOn, carried) {
  if (!openOn) return html;
  const block = configBlock(html);
  if (block?.config) {
    const inner = /"theme"\s*:\s*"[^"]*"/.test(block.inner)
      ? block.inner.replace(/"theme"\s*:\s*"[^"]*"/, `"theme": ${JSON.stringify(openOn)}`)
      : block.inner.replace('{', `{ "theme": ${JSON.stringify(openOn)},`);
    return html.slice(0, block.innerStart) + inner + html.slice(block.innerEnd);
  }
  if (carried(openOn)) fail(`--theme ${openOn}: the deck has no configuration block to open it from`);
  return html;
}

/**
 * The summary's themes line: the one it opens on, the others it can switch
 * to, and why each is there — marked, or asked for with --themes — and where
 * one came from when it was not this install (a themes/ folder beside the
 * deck, a marketplace).
 */
export function themesLine({ html, openOn, ownTheme, themeNames, activeTheme, markedShippedNames, marked, brandNames, systems, ownThemeFiles }) {
  // a brand theme opens on top of the base, which is then the one embedded as active
  const opening = (openOn && !brandNames.includes(openOn) ? openOn : null) ?? (ownTheme ? themeNames[0] : activeTheme);
  const tagged = (n, ...why) => {
    const bits = [...why, ownThemeFiles.has(n) ? 'own file' : null].filter(Boolean);
    return bits.length ? `${n} (${bits.join(', ')})` : n;
  };
  const parts = [tagged(opening, 'opens on', ownTheme ? 'its own' : null)];
  const chosen = themeNames.filter((n) => n !== opening && !markedShippedNames.includes(n));
  if (chosen.length) parts.push(chosen.map((n) => tagged(n)).join(', '));
  const shippedMarked = markedShippedNames.filter((n) => n !== opening);
  if (shippedMarked.length) parts.push(`${shippedMarked.join(', ')} (marked)`);
  const byMarket = new Map();
  for (const r of marked) {
    const m = r.ref.split('@')[1];
    byMarket.set(m, [...(byMarket.get(m) ?? []), r.name]);
  }
  for (const [m, names] of byMarket) parts.push(`${names.join(', ')} (marked, from ${m})`);
  // the design systems' own themes, and the one it opens on when that is one of them
  const opensBrand = [openOn, configTheme(html)].find((n) => n && brandNames.includes(n));
  if (opensBrand) parts[0] = tagged(opening, 'under it');
  for (const s of systems) {
    const names = s.block.brandThemes ?? [];
    if (names.length) parts.push(`${names.map((n) => (n === opensBrand ? `${n} (opens on)` : n)).join(', ')} (${s.name}'s own)`);
  }
  return `  themes   ${parts.join(' · ')}\n`;
}
