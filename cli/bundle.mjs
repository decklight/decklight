#!/usr/bin/env node
// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

/**
 * decklight bundle — flatten Decklight decks into ONE self-contained HTML file
 * (send it to anyone; opens from disk, no server, no sibling files).
 *
 *   decklight bundle <deck.html> [-o out.html] [--themes …]              single deck
 *   decklight bundle <deck.html> --all [-o out.html] [--title "…"]       whole playlist, merged
 *   decklight bundle <a.html> <b.html> … [-o out.html] [--title "…"]     explicit list, merged
 *
 * What gets inlined:
 *   - the runtime  : <script src=…decklight.js>  → <script>…</script>
 *   - structure css: <link …decklight.css>       → <style>…</style>
 *   - themes       : the theme <link> is replaced by <style data-theme="name">
 *                    blocks (inactive ones carry media="not all"; the engine's
 *                    inline-theme mode toggles them — picker/?theme= work).
 *                    Every theme the deck MARKS from a marketplace
 *                    ("markedThemes") is inlined too, from this machine's
 *                    copy of that marketplace (SPEC THEME_DISTRIBUTION).
 *   - terminals    : data-cast="url" casts are embedded and switched to
 *                    data-cast-inline (fetch is blocked on file://).
 *   - images       : <img src> and srcset, SVG <image href>, data-background-image
 *                    and data-background-poster → data: URIs (background VIDEOS
 *                    stay external, with a notice). Every relative reference
 *                    still left at the end is named in a notice.
 *   - design systems: every one the deck references ("designSystems") — its
 *                    stylesheet with each relative url() as a data: URI, its
 *                    meta and its layouts, the blocks every server injects
 *                    (SPEC DESIGN_SYSTEMS), so layouts expand from file://.
 *   - audio        : with --audio, every recorded narration file (a track's
 *                    folder, a local manifest's files) as a data: URI the
 *                    runtime plays in place of the path; `--audio aac|opus`
 *                    re-encodes each small first. Off by default.
 *   - fonts        : every font package the deck references ("fonts") — its
 *                    faces as data: URIs in @font-face rules, and its meta
 *                    (SPEC FONTS), so the type is the same from file://.
 *
 * MERGE mode (--all or several inputs): every module's <section>s are
 * concatenated into one deck, in order. Each module's first section gets
 * data-module="<title>" — the engine's module menu (M) and chrome tag then
 * navigate in-file instead of across files, and the per-module playlist
 * config is stripped (it has no meaning inside a single file).
 */

import fs from 'node:fs';
import path from 'node:path';
import { makeFail, runMain } from './util.mjs';
import { PKG } from './pkg.mjs';
import { containment } from './bundle-contain.mjs';
import { firstExecutableScript, hasRuntime, linkRuntime, withDoctype } from './runtime-link.mjs';
import { isMain } from '../tools/args.mjs';
import { AUDIO_CHOICES } from './bundle-audio.mjs';
import { injectBeforeBodyEnd } from '../tools/deck-html.mjs';
import { relativeRefs } from './bundle-refs.mjs';
import { BUNDLE_HELP, parseBundleArgs } from './bundle-args.mjs';
import { applyTransforms, bundleReader, playlistNotice, readSource } from './bundle-source.mjs';
import { findTheme, inlineThemes, markedThemes, openOnConfig, requestedThemes, settleThemes, themeFileIn, themesLine } from './bundle-themes.mjs';
import { collectDesignSystems, collectFonts, designsLine, fontsLine, insertPackages } from './bundle-packages.mjs';
import { embedCasts, inlineImages, inlineScripts, inlineStylesheets } from './bundle-assets.mjs';
import { narrationAudioBlocks, narrationManifests, narrationSidecars } from './bundle-narration.mjs';

const fail = makeFail('bundle');

// --------------------------------------------------------------- languages

/**
 * `--languages all|fr,es` (SPEC TRANSLATION_SWITCH): the deck and each of its
 * languages, every one bundled as a self-contained file of its own beside the
 * output (`out.html`, `out.fr.html`), each switch linking the others by
 * their new names. Every other option applies to each file alike.
 */
async function bundleLanguages(argv, at, opts) {
  const { knownLanguages, languageFiles, tagProblem } = await import('./translate.mjs');
  const { withAlternates } = await import('./translate-core.mjs');
  const { withConfigKeys } = await import('./runtime-link.mjs');
  const { deckLang } = await import('../tools/deck-html.mjs');
  const spec = argv[at + 1];
  if (!spec || spec.startsWith('-')) fail('--languages takes all, or the languages to carry: --languages fr,es');
  const rest = [...argv.slice(0, at), ...argv.slice(at + 2)];
  const valueFlags = new Set(['-o', '--themes', '--theme', '--transform', '--title', '--module', '--allow-outside']);
  const inputs = rest.filter((a, i) => !a.startsWith('-') && !valueFlags.has(rest[i - 1]) && !(rest[i - 1] === '--audio' && AUDIO_CHOICES.includes(a)));
  if (inputs.length !== 1 || rest.includes('--all')) fail('--languages bundles one deck and its languages: give the source deck alone');
  const source = path.resolve(inputs[0]);
  if (!fs.existsSync(source)) fail(`deck not found: ${source}`);
  const sourceHtml = fs.readFileSync(source, 'utf8');
  const candidates = spec === 'all' ? knownLanguages(source, sourceHtml) : spec.split(',').map((s) => s.trim()).filter(Boolean);
  const roots = rest.flatMap((arg, i) => arg === '--allow-outside' && rest[i + 1] ? [rest[i + 1]] : []);
  const dir = path.dirname(source);
  const checkDeck = containment(dir, { roots });
  const langs = candidates.filter((lang) => {
    const problem = tagProblem(lang);
    if (problem) fail(problem);
    const file = path.basename(languageFiles(source, lang).deck);
    const checked = checkDeck(file);
    if (!checked.ok) fail('the translation ' + file + ' is not bundled: ' + checked.why);
    if (fs.existsSync(checked.abs)) return true;
    if (spec !== 'all') fail(`no ${file} beside ${path.basename(source)} — decklight translate ${path.basename(source)} --to ${lang}`);
    return false;
  });
  if (!langs.length) fail(`${path.basename(source)} has no translations to carry — decklight translate ${path.basename(source)} --to fr`);
  const oi = rest.indexOf('-o');
  const out = path.resolve(oi >= 0 ? rest[oi + 1] : path.join(path.dirname(source), `${path.basename(source, '.html')}-standalone.html`));
  const outFor = (l) => out.replace(/(\.html?)?$/i, (ext) => `.${l}${ext || '.html'}`);
  const withOut = (file, o) => { const r = rest.map((a) => (path.resolve(a) === source ? file : a)); const j = r.indexOf('-o'); if (j >= 0) r.splice(j, 2); return [...r, '-o', o]; };
  const from = deckLang(sourceHtml);
  const alternates = [...(from ? [{ lang: from, href: path.basename(out) }] : []), ...langs.map((l) => ({ lang: l, href: path.basename(outFor(l)) }))];
  const written = [out];
  await bundleMain(withOut(source, out), { ...opts, finalize: (html) => withAlternates(withConfigKeys(html, { languages: langs, translationOf: null }) ?? html, []) });
  for (const l of langs) {
    await bundleMain(withOut(languageFiles(source, l).deck, outFor(l)), {
      ...opts, finalize: (html) => withAlternates(withConfigKeys(html, { languages: null, translationOf: path.basename(out) }) ?? html, alternates),
    });
    written.push(outFor(l));
  }
  process.stdout.write(`languages: ${[from, ...langs].filter(Boolean).join(', ')} — ${written.map((w) => path.basename(w)).join(', ')}, each self-contained, each switching to the others\n`);
  if (opts.report) Object.assign(opts.report, { languages: written });
  return 0;
}

/** A file that travels alone shows no language switch: a link to a file that did not travel is a dead row. */
async function oneLanguage(html) {
  if (!/"languages"\s*:|"translationOf"\s*:|data-decklight-lang/.test(html)) return html;
  const { withAlternates } = await import('./translate-core.mjs');
  const { withConfigKeys } = await import('./runtime-link.mjs');
  return withAlternates(withConfigKeys(html, { languages: null, translationOf: null }) ?? html, []);
}

/**
 * `client` is the sigstore seam — see publishMain; omitted, the real one is used.
 * `report`, when given, is filled with `{ out, notices }` once the file is
 * written: where it went and the notes printed after it, for a caller (the edit
 * server's bundle card) that says them somewhere other than this terminal.
 * `estimate` stops before writing and answers the file's size without its
 * audio, and what each way of carrying the audio adds. `finalize` is the last
 * word on the page before it is marked bundled (`--languages` uses it).
 *
 * Each step below is a function of plain values, in cli/bundle-*.mjs; the
 * order is the feature: transforms see the deck as written, the themes are
 * flattened before the stylesheets, and signing comes before the write.
 */
export async function bundleMain(argv = process.argv.slice(2), { client, estimate = false, report = null, finalize = null } = {}) {
  const at = argv.indexOf('--languages');
  if (at >= 0) return bundleLanguages(argv, at, { client, estimate, report });
  if (!argv.length || argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write(BUNDLE_HELP);
    return 0;
  }

  const o = parseBundleArgs(argv);
  const firstPath = path.resolve(o.inputs[0]);
  if (!fs.existsSync(firstPath)) fail(`deck not found: ${firstPath}`);
  const deckDir = path.dirname(firstPath);
  const notices = [];
  // decks named on the command line are the user's choice, and their folders with them
  const io = bundleReader(deckDir, [...o.allowOutside, ...(o.inputs.length > 1 ? o.inputs.map((p) => path.dirname(path.resolve(p))) : [])]);
  const { html: source, jobs, chapter, outPath } = readSource(o, io, firstPath, notices);
  let html = await applyTransforms(source, o.transformNames, notices);

  // The deck as the author wrote it, before anything is spliced in. The playlist
  // check reads THIS: the runtime's own source says `playlist:` too, and
  // matching the inlined page flagged every deck that links the runtime.
  const sourceHtml = html;
  io.authored = html;
  // A deck as data (#520) carries no runtime at all: the servers reference it
  // on the way out, and so does this — the same references, added by the same
  // function — after which it is the linked deck the steps below already know
  // how to flatten. What a bundle embeds is what the deck was playing with.
  const linked = !hasRuntime(html);
  if (linked) html = linkRuntime(html);
  // A bundle is served from wherever it lands, by a server that adds nothing:
  // a deck written without a doctype gets one here, or it would lay out in
  // quirks mode there (#1190). linkRuntime already did it for a linked deck.
  html = withDoctype(html);

  // ── themes, design systems, fonts
  const { ownTheme, themeLinkTag, themeHref, linkedTheme } = findTheme(html, linked);
  const themesDir = path.resolve(deckDir, path.dirname(themeHref));
  const themeFile = themeFileIn(themesDir, deckDir, io.inside);
  const requested = requestedThemes({ html, ownTheme, themesSel: o.themesSel, linkedTheme, themesDir }, notices);
  const marked = markedThemes(sourceHtml);
  const decks = () => (jobs
    ? jobs.map((j) => ({ label: j.title, html: fs.readFileSync(j.path, 'utf8') }))
    : [{ label: path.basename(firstPath), html: sourceHtml }]);
  const { systems, systemsLeftOut } = collectDesignSystems(decks(), o.allowMissingSystems, notices);
  const { fonts, fontsLeftOut } = collectFonts(decks(), o.allowMissingFonts, notices);
  if (o.openOn !== null && !/^[\w-]+$/.test(o.openOn)) fail(`--theme ${JSON.stringify(o.openOn)} is not a theme name`);
  // a design system's own themes (SPEC BRAND_PALETTE) come in its blocks, like a marked theme's
  const brandNames = systems.flatMap((s) => s.block.brandThemes ?? []);
  const markedNames = marked.map((r) => r.name);
  const carried = (n) => markedNames.includes(n) || brandNames.includes(n);
  const { themeNames, markedShippedNames, activeTheme } = settleThemes(
    { themeNames: requested, openOn: o.openOn, ownTheme, linkedTheme, carried, sourceHtml }, notices);
  const themed = inlineThemes(html, { ownTheme, themeNames, activeTheme, themeLinkTag, markedShippedNames, marked, themeFile, themesDir });
  html = openOnConfig(themed.html, o.openOn, carried);

  // ── what the markup points at
  html = inlineStylesheets(html, io.read, notices);
  html = inlineImages(html, io.imageDataUri, notices);
  html = inlineScripts(html, io.read, notices);
  const casts = embedCasts(html, io.read);
  html = casts.html;

  // ── narration
  const track = { deckDir, chapter, inside: io.inside };
  const sidecars = narrationSidecars(html, track, notices);
  const voiceManifests = narrationManifests(html, { ...track, cameraManifests: sidecars.cameraManifests }, notices);
  const audio = await narrationAudioBlocks(html, { ...track, estimate, audioChoice: o.audioChoice }, notices);

  // ── assemble
  html = insertPackages(html, systems, fonts);
  const embeds = [...casts.embeds, ...sidecars.embeds, ...voiceManifests, ...audio.embeds];
  if (embeds.length) {
    const injected = injectBeforeBodyEnd(html, embeds.join('\n') + '\n');
    if (injected === null) fail('deck has no </body>');
    html = injected;
  }
  if (!jobs) {
    const playlist = playlistNotice(sourceHtml);
    if (playlist) notices.push(playlist);
  }
  const left = leftoverNotice(html, notices);
  if (left) notices.push(left);
  // its languages: the ones that travel with it, or none (TRANSLATION_SWITCH)
  html = withBundledMarker(finalize ? finalize(html) : await oneLanguage(html));
  // An estimate (the edit server's bundle card) stops here: the file as it
  // would be without its audio, and what each way of carrying the audio adds.
  if (estimate) return { base: Buffer.byteLength(html, 'utf8'), audio: audio.audioEstimate };

  // Signing happens BEFORE the write, and that ordering is the feature
  // (INTEGRITY#SIGNING): a failed signature must leave no artifact behind, or
  // the unsigned file sitting there afterwards gets picked up later and sent as
  // though it were finished. Bytes, not a path, for exactly this reason.
  const bundleSig = o.sign ? await signBundle(html, client) : null;
  fs.writeFileSync(outPath, html);
  const kb = (fs.statSync(outPath).size / 1024).toFixed(1);
  const what = jobs ? `${jobs.length} modules` : path.basename(firstPath);
  process.stdout.write(`bundled ${what} → ${outPath} (${kb} KB)\n`);
  process.stdout.write(runtimeLine(linked, io.fromInstall));
  process.stdout.write(themesLine({
    html, openOn: o.openOn, ownTheme, themeNames, activeTheme, markedShippedNames, marked, brandNames, systems, ownThemeFiles: themed.ownThemeFiles,
  }));
  process.stdout.write(designsLine(systems, systemsLeftOut));
  process.stdout.write(fontsLine(fonts, fontsLeftOut));
  if (bundleSig) await writeSignature(html, bundleSig, { outPath, firstPath, deckFile: o.deckFile, client });
  for (const n of notices) process.stdout.write(`note: ${n}\n`);
  if (report) Object.assign(report, { out: outPath, notices });
}

// ------------------------------------------------------------------ finishing

/**
 * What the file still points at outside itself. A bundle is sent as one file,
 * so every relative reference left in it is something that will not travel:
 * each is named, once, unless a notice already named it (#1095).
 */
export function leftoverNotice(html, notices) {
  const said = notices.join('\n');
  const left = relativeRefs(html).filter((u) => !said.includes(u));
  return left.length
    ? `${left.length} relative reference(s) stay outside the bundle; ship them next to it, or they will not load:\n    `
      + left.join('\n    ')
    : null;
}

/** The mark that says a file is a bundle, ahead of its first executable script. */
export function withBundledMarker(html) {
  const at = firstExecutableScript(html) ?? 0;
  return html.slice(0, at) + '<meta name="decklight-bundled" content="">\n' + html.slice(at);
}

/**
 * The summary's runtime line: where the copy in the file came from. A deck
 * that is data (#520) carries none — which reads like a warning unless it
 * says it is the SOURCE deck that carried none, and the file that has one.
 */
export function runtimeLine(linked, fromInstall) {
  const runtimeFrom = linked ? 'embedded from this install (the source deck carries no runtime)'
    : fromInstall.has('decklight.js') ? 'embedded from this install (the source deck links it)'
      : "embedded from the source deck's own copy";
  return `  runtime  decklight ${PKG.version} — ${runtimeFrom}\n`;
}

/** Sign the bytes about to be written. Through fail(), so an unsigned-because-offline bundle reads as a decision the tool explains rather than a stack trace. */
async function signBundle(html, client) {
  const { signBytes } = await import('./sign.mjs');
  try { return await signBytes(Buffer.from(html, 'utf8'), { client }); } catch (e) { fail(e.message); }
}

/**
 * The detached signature beside the file, read back the way a recipient will
 * (a signature this command cannot verify itself is not one to hand anybody),
 * and with `--deck` the pair as one `.decklight` container (DECK_FILE),
 * because two files is one more than people forward.
 */
async function writeSignature(html, bundleSig, { outPath, firstPath, deckFile, client }) {
  const { writeSidecar, verifyBytes, formatSignature } = await import('./sign.mjs');
  const sidecar = writeSidecar(outPath, bundleSig);
  process.stdout.write(`signed → ${sidecar} (detached — the sidecar is the authority; send both)\n`);
  process.stdout.write(`${formatSignature(await verifyBytes(html, bundleSig, { client }), { indent: '  ' })}\n`);
  if (!deckFile) return;
  const { packContainer, containerFor, originOf, runtimeVersionOf } = await import('./deckfile.mjs');
  const { bytes } = packContainer({
    payload: html,
    signature: bundleSig,
    name: path.basename(outPath),
    runtime: runtimeVersionOf(html),
    origin: originOf(firstPath),
  });
  const container = containerFor(outPath);
  fs.writeFileSync(container, bytes);
  process.stdout.write(`packed → ${container} (${(bytes.length / 1024).toFixed(1)} KB — `
    + 'the deck, its signature and a manifest in one file; rename it .html and a browser still plays it)\n');
}

if (isMain(import.meta.url)) process.exitCode = await runMain('bundle', bundleMain);
