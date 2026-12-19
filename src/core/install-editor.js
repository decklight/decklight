// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

import { EDIT_ROUTES } from '../../shared/edit-routes.mjs';
import { createEditMode } from './editmode.js';
import { createAuthoring } from './authoring.js';
import { createEditBar } from './editbar.js';
import { installEditorTools } from './editor-tools.js';
import { createInspector } from './inspector.js';
import { createSlideSettings } from './slide-settings.js';
import { createBuildsPanel } from './builds-panel.js';
import { createBuildEdit } from './build-edit.js';
import { createOptionsTab } from './options-tab.js';
import { createConceptTools } from './concept-tools.js';
import { createStyleClip } from './style-clip.js';
import { brandSnapper } from './colorpicker.js';
import { createDesignSystemsPicker, createSlideTemplatePicker, createLookOffer } from './design-systems.js';
import { createMarketplaces, autoCheckToastText } from './marketplaces.js';
import { createConceptsEditor } from './concepts.js';
import { createLayoutPicker } from './layout-picker.js';
import { createEditCommit } from './edit-commit.js';
import { conceptsOn } from './concept-analysis.js';
import { applyConcepts, conceptFill } from './svg.js';
import { pageDesignSystems } from './design-system.js';
import { boundedFetch } from './devmode.js';
import { ringFor } from './layout.js';
import { deckFetch } from './session.js';
import { TOAST } from './durations.js';
import { createIPhoneSource } from './iphone-recorder.js';
import { createTakePreview } from './recording-review.js';

export function installEditor({
  root, config, params, instance, runtime, overlays, stage, printMode, captureMode,
  toast, actionToast, problemToast, progressToast, debugLog, debugReload, copyText,
  choiceCard, fonts, languages, narration, review, sources, themes, deckCheck,
  notesDraftOf, notesSegs, toggleCaptions, toggleEditor, deckHistory, cycleLayout,
  layout, layoutVariant, settleVariant, showVariant, pickerSystems, plainVariant, autoPinY, splitContent,
  refreshSlide, setHidden, overviewSlide, toggleOverviewAfterReload, takePendingReview,
  present, upstream,
}, connection) {
  let inspector, layoutPicker;
  runtime.recordingTools = {
    createIPhoneSource, createTakePreview,
    handlesKey: (e) => (e.key === 'Enter' || e.key === ' ') && e.target?.closest?.('.rec-iphone button, .rec-iphone-actions button, .rec-play, .rec-review'),
  };

  // Design systems… (SPEC DESIGN_SYSTEMS): the registered marketplaces'
  // design systems, toggled for this deck through the edit server
  // Marketplaces… (SPEC MARKETPLACES_SCREEN): every registered catalog, which
  // ones are behind their source, update and what's new, and `decklight
  // marketplace add` without leaving the deck; after an add or an update
  // every picker that lists what the marketplaces offer asks again, so the
  // catalog as it now is is in them at once
  const marketplaces = createMarketplaces({
    root, toast,
    base: () => (editmode?.available() ? editmode.base() : null),
    onChanged: () => { themes.refreshOffered(); fonts.refreshOffered(); },
    // a deck the update left behind its design system: Migrate, in the agent panel
    migrate: (ref) => editmode?.migrateDesignSystem(ref),
    debugLog: (...a) => debugLog(...a),
  });
  overlays.register({ isOpen: marketplaces.isOpen, close: marketplaces.close, keydown: marketplaces.keydown });
  const designSystems = createDesignSystemsPicker({
    root, toast,
    base: () => (editmode?.available() ? editmode.base() : null),
    addMarketplace: (opts) => marketplaces.open({ ...opts, view: 'add' }),
    // how many slides stand on its templates — what stopping using it takes from
    slidesUsing: (name) => (instance?._sections ?? []).filter((s) => s.getAttribute('data-template')?.startsWith(`${name}/`)).length,
    debugLog: (...a) => debugLog(...a),
  });
  overlays.register({ isOpen: designSystems.isOpen, close: designSystems.close, keydown: designSystems.keydown });
  // Concept colors… (SPEC SVG_DIAGRAMS, #718): every concept the deck's
  // diagrams name, pinned to a slot through the edit server, repainted live
  const conceptsEditor = createConceptsEditor({
    root, toast, stage: () => stage,
    base: () => (editmode?.available() ? editmode.base() : null),
    concepts: () => config.concepts ?? {},
    // a pin repaints the slides and the inspector's swatches with them
    apply: (map) => { config.concepts = map; applyConcepts(stage, config.concepts); inspector?.refresh?.(); },
    pageId: () => editmode?.pageId?.() ?? '',
    debugLog: (...a) => debugLog(...a),
    // pick mode attaches through the concept tools; ←/→ visit the slides a concept is on
    tools: () => conceptTools,
    slide: () => instance?.state.slide ?? 1,
    goto: (n) => instance.goto(n, 0),
  });
  // modal except in pick mode, where the arrows go on to the deck to walk the slides
  overlays.register({ isOpen: conceptsEditor.isOpen, close: conceptsEditor.close, keydown: conceptsEditor.keydown, modal: conceptsEditor.modal });
  // Use slide template…: this slide into a layout, to another, out of
  // one, or a new slide in one — written by the edit server
  // The look a design system was drawn for (SPEC DESIGN_SYSTEMS): offered
  // after an add, previewed live on the slide — the theme and the font
  // applied without being kept — and written only on ⏎.
  const lookOffer = createLookOffer({
    root, toast,
    base: () => (editmode?.available() ? editmode.base() : ''),
    debugLog: (...a) => debugLog(...a),
    preview: (look) => {
      const was = { theme: themes.currentTheme(), font: fonts.current() };
      if (look.themeChanges && look.theme) themes.applyTheme(look.theme, true, { persist: false });
      if (look.fontChanges && look.font) fonts.apply(look.font, { silent: true, persist: false });
      return was;
    },
    restore: (was) => {
      if (was?.theme) themes.applyTheme(was.theme, true, { persist: false });
      if (was?.font) fonts.apply(was.font, { silent: true, persist: false });
    },
    keep: (look) => {
      if (look.themeChanges && look.theme) themes.applyTheme(look.theme, true);
      if (look.fontChanges && look.font) fonts.apply(look.font, { silent: true });
    },
  });
  overlays.register({ isOpen: lookOffer.isOpen, close: lookOffer.close, keydown: lookOffer.keydown });
  /** A design system the deck uses whose look the deck does not wear — the layout picker's one-line offer. */
  function lookHint() {
    const themeNames = themes.themeList();
    const fontIds = fonts.list().map((f) => f.id);
    for (const sys of pageDesignSystems().values()) {
      const theme = (sys.recommendedThemes ?? []).map((t) => t.split('@')[0]).find((t) => themeNames.includes(t)) ?? null;
      const fontRow = (sys.recommendedFonts ?? []).map((t) => t.split('@')[0]).map((id) => fonts.list().find((f) => f.id === id))
        .find(Boolean) ?? null;
      const font = fontRow && fontIds.includes(fontRow.id) ? fontRow.id : null;
      const themeChanges = !!theme && config.theme !== theme;
      const fontChanges = !!font && config.font !== font;
      if (themeChanges || fontChanges) {
        return { ref: sys.name, title: sys.title || sys.name, theme, font, fontLabel: fontRow?.label, themeChanges, fontChanges };
      }
    }
    return null;
  }
  const slideTemplates = createSlideTemplatePicker({
    root, toast, deck: () => instance,
    base: () => (editmode?.available() ? editmode.base() : null),
    lookHint, offerLook: (o) => lookOffer.show(o),
    debugLog: (...a) => debugLog(...a),
  });
  overlays.register({ isOpen: slideTemplates.isOpen, close: slideTemplates.close, keydown: slideTemplates.keydown });
  const editmode = createEditMode({
    connection,
    present, upstream,
    root, config, params, printMode, toast, actionToast, progress: progressToast, debugLog, debugReload, overlays, instance, runtime,
    notesSegs, notesDraft: notesDraftOf,
    // a migration's skill the agent does not have yet: where it goes (#893)
    choiceCard,
    // what an export renders in — the theme on screen, not the deck's default (#547)
    renderTheme: () => themes.renderTheme(),
    // what a preview frame looks like — the history's included — the same
    previewQuery: () => themes.previewQuery(),
    // the deck's captions, which the history's preview follows (C there flips them)
    captionsOn: () => narration.status().captionsOn, toggleCaptions,
    // a reviewed script, heard in the live voice (fixreview.js)
    speak: (text, btn) => narration.hear(text, btn),
    openTrackVoice: narration.openTrackVoice,
    // the names the menu's Concept ▸ offers: the deck's, as its diagrams and its configuration know them (#718)
    knownConcepts: () => conceptsOn(stage, config.concepts ?? {}).map((c) => c.name),
  });
  if (!printMode && !captureMode && !params.has('embedded')) {
    editmode.onElementEditChange(narration.setWriteMode);
  }
  // Putting shapes into a concept, from anywhere (SVG_DIAGRAMS): one write for
  // any number of shapes, in place, and the look-alikes offered after one
  const conceptTools = createConceptTools({
    stage: () => stage, editmode: () => editmode, choiceCard, toast,
    repaint: () => { applyConcepts(stage, config.concepts ?? {}); conceptsEditor.refresh(); inspector?.refresh?.(); },
    debugLog: (...a) => debugLog(...a),
  });
  editmode.setConceptTools(conceptTools);
  // copy style / paste style (style-clip.js): the menu's rows and ⌥⌘C / ⌥⌘V on a selection
  const styleClip = createStyleClip({
    save: (body) => editmode.saveStyles(body), toast,
    repaint: () => { applyConcepts(stage, config.concepts ?? {}); conceptsEditor.refresh(); inspector?.refresh?.(); },
    // a deck held to its brand takes no literal colour: the nearest swatch instead (SPEC BRAND_PALETTE)
    snap: () => (themes.brandLocked() ? brandSnapper([...pageDesignSystems().values()], themes.currentTheme()) : null),
    debugLog: (...a) => debugLog(...a),
  });
  editmode.setStyleClip(styleClip);
  editmode.setEditConcepts((name) => conceptsEditor.open({ select: name }));
  // an add left a look to offer, before the reload it caused (SPEC
  // DESIGN_SYSTEMS): offered once the page knows it is authoring
  editmode.settled().then(() => { if (editmode.available()) lookOffer.resume(); });
  editmode.settled().then(() => { if (editmode.available()) toggleOverviewAfterReload(); });
  // A design-system slide that could not be expanded, or a design system the
  // page could not have (SPEC DESIGN_SYSTEMS): badged on the slide and said
  // once — while AUTHORING only. Presenting falls back to the plain content
  // silently; a render or a preview has no one to tell.
  editmode.settled?.().then(() => {
    if (!editmode.available() || printMode || params.has('embedded') || params.has('capture')) return;
    root.classList.add('decklight-authoring');
    const systems = [...document.querySelectorAll('meta[name="decklight-design-system-missing"]')].map((m) => m.content);
    const slides = instance._sections.map((s, i) => [i + 1, s.getAttribute('data-ds-missing')]).filter(([, why]) => why);
    if (!systems.length && !slides.length) return;
    if (systems.length) {
      // the row in Check deck… says the same, with the fix when a registered marketplace holds the update
      problemToast(`design ${systems.length === 1 ? 'system' : 'systems'} not on this machine: ${systems.map((x) => x.split(' — ')[0]).join('; ')}`
        + ` — ${systems.length === 1 ? '1 problem' : `${systems.length} problems`}`, { rule: 'ds-unresolved' });
    } else {
      toast(`slide ${slides[0][0]}: ${slides[0][1]}${slides.length > 1 ? ` (and ${slides.length - 1} more)` : ''} — shown as plain content`, TOAST.error);
    }
    for (const m of systems) debugLog('design-system', `missing ${m}`);
    for (const [n, why] of slides) debugLog('design-system', `slide ${n}: ${why}`);
  });
  // A deck written for an older major of its design system (SPEC
  // DESIGN_SYSTEM_MIGRATIONS): the server says so in a meta, with the renames
  // and what moves them; said once a session while authoring, like the
  // off-brand theme, because the slides only lose colours and say nothing.
  // The toast is a POINTER (PRESENTING_EDITING): the whole sentence, and
  // Migrate, are Check deck…'s row for it, where every other problem is too,
  // so it says there is one with a fix and opens the panel on that row. It
  // stays up until the author dismisses it or goes; once migrated the deck
  // records the version, the meta is gone, and so is the toast.
  editmode.settled?.().then(() => {
    if (!editmode.available() || printMode || params.has('embedded') || params.has('capture')) return;
    for (const m of document.querySelectorAll('meta[name="decklight-design-system-behind"]')) {
      debugLog('design-system', `behind: ${m.content}`);
      const key = `decklight-design-system-behind:${location.pathname}:${m.content}`;
      try { if (sessionStorage.getItem(key)) continue; sessionStorage.setItem(key, '1'); } catch { /* no storage: say it each load */ }
      const ref = m.getAttribute('data-ref');
      const title = m.content.split(':')[0];
      problemToast(`${title}: this deck is behind the version this machine serves — 1 problem with a fix`, { rule: 'ds-behind', ref });
    }
    offerMarketplaceUpdates();
  });
  // The marketplace auto-check (SPEC MARKETPLACES_SCREEN), when the author
  // turned it on: what it found behind, offered in ONE toast that stays.
  // Update is ⏎ on that row of Marketplaces… (the update, then what's new
  // and any Migrate it brings); Dismiss is remembered by the server at that
  // commit, so the same update is not offered again. Once a session per
  // offer, because every write reloads the page. Asked on load and again
  // when a starting server's check lands; it never updates anything itself.
  let offerToast = null;
  async function offerMarketplaceUpdates() {
    if (!editmode.available() || printMode || params.has('embedded') || params.has('capture')) return;
    let offers = [];
    try {
      const j = await (await deckFetch(`${editmode.base()}${EDIT_ROUTES.getMarketplaceAutoCheck.path}`)).json();
      offers = j?.ok ? j.offers ?? [] : [];
    } catch { return; }
    const key = `decklight-marketplace-offer:${offers.map((o) => `${o.name}@${o.remote}`).join(',')}`;
    try { if (!offers.length || sessionStorage.getItem(key)) return; sessionStorage.setItem(key, '1'); } catch { if (!offers.length) return; }
    for (const o of offers) debugLog('marketplace', `offered: ${o.text}`);
    offerToast?.close();
    const dismiss = () => Promise.all(offers.map((o) => deckFetch(`${editmode.base()}${EDIT_ROUTES.postMarketplaceAutoCheck.path}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dismiss: o.name, remote: o.remote }),
    }).catch(() => {})));
    offerToast = actionToast(autoCheckToastText(offers), [
      ...(offers.length === 1 ? [['Update', () => { marketplaces.open({ update: offers[0].name }); }]] : []),
      ['Marketplaces…', () => { marketplaces.open(); }],
    ], { onDismiss: dismiss });
  }
  editmode.onMarketplaces?.(() => { offerMarketplaceUpdates(); });
  // Double-click text to edit it, drop a picture to add it (authoring.js):
  // the two gestures every editor teaches, on top of the routes above.
  const authoring = createAuthoring({ root, instance, toast, editmode, debugLog });
  // Editing's face (editbar.js): the bar E opens, and click-to-select on the
  // slide. A surface over the gestures and keys above, never a second path.
  const editbar = createEditBar({
    root, instance, editmode, authoring, toast, debugLog,
    toggleEditor, cycleLayout, deckHistory,
    enabled: () => !printMode && !params.has('embedded') && !captureMode,
    addMenu: (btn) => addContent.open(btn),
    layoutMenu: () => layoutPicker.open(),
  });
  // The layout picker (layout-picker.js): the bar's Layout button and the
  // palette's Slide layout…; every write goes through the edit server
  const layoutCommit = createEditCommit(editmode);
  layoutPicker = createLayoutPicker({
    root, toast, debugLog: (...a) => debugLog(...a),
    slideOf: () => instance.state.slide,
    sectionAt: (idx) => instance._sections[idx - 1],
    available: () => editmode.available(),
    unavailableMessage: () => editmode.cannot('picking a layout'),
    anchor: () => editbar.layoutButton(),
    opening: () => overlays.opening(layoutPicker),
    page: {
      systems: pickerSystems,
      // the ring of the slide as a PLAIN slide: what it can take once out of a template
      ring: (idx) => {
        const sec = instance._sections[idx - 1];
        if (!sec) return [];
        if (!sec.hasAttribute('data-template')) return layout.ring(idx);
        const plain = plainVariant(sec).section;
        return ringFor({ autoPins: autoPinY(plain, config) !== null, hasSplitPair: splitContent(plain).length > 1 });
      },
      plan: async (idx, ref) => {
        const q = new URLSearchParams({ slide: String(idx), template: ref });
        const r = await boundedFetch(`${editmode.base()}${EDIT_ROUTES.getSlideTemplatePreview.path}?${q}`);
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !j.ok) throw new Error(j.error || `the edit server answered ${r.status}`);
        return j;
      },
      variant: layoutVariant,
      settle: settleVariant,
      show: showVariant,
      pick: (name, idx) => { layout.pick(name, idx); editbar.refresh(); },
      // a template is laid out at load, so this write reloads every page (not quiet)
      sendTemplate: (body) => layoutCommit.post(EDIT_ROUTES.postSlideTemplate, body, { quiet: false }),
      slideSize: () => ({ width: config.width, height: config.height }),
    },
  });
  overlays.register(layoutPicker);
  // another slide, or another page's pick of this one: the picker is about a slide that has changed
  instance.on('slide', () => layoutPicker.cancel());
  root.addEventListener('decklight:layout', () => layoutPicker.cancel());
  const { addContent, clipboard, deckSettings, findReplace, openInEditor, pictures } = installEditorTools({
    root, instance, runtime, editmode, authoring, editbar, overlays,
    toast, actionToast, debugLog, choiceCard, styleClip, setHidden,
    inspector: () => inspector,
    overviewSlide,
  });
  inspector = createInspector({
    root, overlays, toast, copyText, runtime,
    pictures: () => pictures,
    // the Colors tab's Concept row: the deck's concepts, and an attach in place
    concepts: () => (conceptTools ? {
      names: () => conceptsOn(stage, config.concepts ?? {}).map((c) => c.name),
      fill: (name) => conceptFill(name, config.concepts ?? {}),
      set: (el, name) => {
        if (name !== null && !/^[a-z][a-z0-9-]{0,40}$/i.test(name)) { toast('a concept is a name: letters, digits and dashes, starting with a letter', TOAST.normal); return null; }
        return conceptTools.attach([el], name);
      },
      // Concept colors…, at `name`'s row: the inspector's way into the deck's concepts
      edit: (name) => conceptsEditor.open({ select: name }),
    } : null),
    instance: () => instance, stage: () => stage,
    editmode: () => editmode, editbar: () => editbar,
    review: () => review, narration: () => narration, sources: () => sources,
    // the deck's brand (SPEC BRAND_PALETTE): held to it or not, and the theme on screen
    brand: () => ({ locked: themes.brandLocked(), theme: themes.currentTheme() }),
    // a chart's numbers changed in the Data tab (chartgrid.js): drawn again from its element
    redrawChart: (el) => { const sec = el?.isConnected ? el.closest('section') : null; if (sec) refreshSlide(sec, { charts: el, scan: el }); },
  });
  // the inspector's tabs are a list a feature adds its own to (addTab); the
  // render harnesses reach it here, as they reach pictures and shapes
  runtime.inspector = inspector;
  // the Slide tab, beside Info with nothing selected (PRESENTING_EDITING):
  // the slide's chapter, transition, hidden, planned time and background, set in place
  inspector.addTab(createSlideSettings({ instance: () => instance, runtime, editmode: () => editmode, toast, setHidden, pictures: () => pictures }).tab, { after: 'info' });
  // the Builds tab (builds-panel.js): the slide's clicks in play order, with or without a selection
  // a node's build settings changed in place (build-edit.js): the Builds tab's, Build ▸'s, Animate ▸'s
  const buildEdit = createBuildEdit({ instance, editmode, toast });
  editmode.setBuildEdit(buildEdit);
  runtime.buildEdit = buildEdit;   // a build changed in place, for the render harnesses
  inspector.addTab(createBuildsPanel({
    instance: () => instance, select: (node) => editbar.selectNode(node, { exact: true }),
    edit: buildEdit, writable: () => !!editmode.available?.(), toast,
    waiting: { shown: () => editbar?.showWaiting(), set: (v) => editbar.setShowWaiting(v), onChange: (fn) => editbar.onWaitingChange(fn) },
  }).tab, { after: 'data' });
  // a selected block's settings as fields: a code block's language, line numbers, fit and steps
  inspector.addTab(createOptionsTab({ instance: () => instance, runtime, editmode: () => editmode, toast }).tab, { after: 'data' });
  // the content editor's way back to the inspector (its HTML tab's other end)
  editmode.setInspectorOpener?.(() => inspector?.open());
  // a review just finished: show what it found; what the panel lists changed under it: read again
  editmode.onReview?.((r) => { if (r.findings.length && takePendingReview()) deckCheck.open(); else deckCheck.refresh(); });
  editmode.onWrite?.(() => deckCheck.refresh());
  // the clipped badge on write mode's slide number: Check deck…, on that slide's row
  editmode.setCheckOpener?.((select) => deckCheck.open(select));
  // the review a quick fix opens (#907): its candidate, stops and decisions, for a headless probe
  runtime.fixReview = editmode.fixReview;

  // the element menu's Inspect, Colors… and Type… (PRESENTING): select what
  // the menu was opened on, then show it in the inspector on that tab
  runtime.selection = () => editbar.selected();   // what is selected, for the render harnesses
  runtime.selectionAll = () => editbar.selectedAll();   // everything selected, the primary first
  runtime.selectNode = (node, opts) => editbar.selectNode(node, opts);   // and a node inside a block selected, as the breadcrumb does
  editmode.setInspect((t, tab, side = null) => {
    if (t?.node) editbar.selectNode(t.node, { exact: true });
    inspector.open({ tab, side });
  });
  editmode.onReady(() => languages.warm());
  return {
    editmode, authoring, editbar, styleClip, addContent, clipboard, deckSettings, findReplace, openInEditor,
    marketplaces, designSystems, conceptsEditor, slideTemplates, conceptTools, layoutPicker, inspector,
  };
}
