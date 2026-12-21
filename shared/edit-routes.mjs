// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// An editor route is declared once here. A relative path is under /deck/edit/.
// A body field with a ? suffix may be omitted or null. Each handler still
// owns conditional requirements, nested shapes, and checks against the deck.
function route(method, path, fields = null, when = null) {
  return Object.freeze({ method, path: path.startsWith('/') ? path : '/deck/edit/' + path, fields, when });
}

export const EDIT_ROUTES = Object.freeze({

  // edit
  postLock: route('POST', 'lock', { locked: 'boolean' }),
  postTts: route('POST', '/deck/tts'),
  getTtsProxy: route('GET', '/deck/tts/'),
  postTtsProxy: route('POST', '/deck/tts/'),
  getLipSyncProxy: route('GET', '/deck/lipsync/'),
  postLipSyncProxy: route('POST', '/deck/lipsync/'),
  postShutdown: route('POST', 'shutdown'),
  postUndo: route('POST', 'undo'),
  postRedo: route('POST', 'redo'),
  postUndoTo: route('POST', 'undo/to', { id: 'string-or-number' }),
  getSteps: route('GET', 'steps'),
  getStepAt: route('GET', 'steps/at'),
  getStepChanges: route('GET', 'steps/changes'),
  getReviewIncoming: route('GET', '/deck/review/incoming'),
  getReviewAt: route('GET', '/deck/review/at'),
  getWizard: route('GET', 'wizard'),
  postWizard: route('POST', 'wizard', { engine: 'string', 'answers?': 'object' }),
  postWizardForget: route('POST', 'wizard/forget', { engine: 'string' }),
  postNarrationRecord: route('POST', 'narration/record'),
  getNarrationIPhone: route('GET', 'narration/iphone'),
  postNarrationIPhone: route('POST', 'narration/iphone'),
  postNarrationReplay: route('POST', 'narration/replay', { dir: 'string', slide: 'integer', 'beat?': 'integer', 'turn?': 'integer', 'rotation?': 'integer', 'keyScreen?': 'boolean' }),
  getNarrationFaceKey: route('GET', 'narration/face-key'),
  postNarrationFaceKey: route('POST', 'narration/face-key', {
    dir: 'string', 'key?': 'string', 'zoom?': 'number', 'crop?': 'object', 'spill?': 'boolean',
  }),
  getNarrationTracks: route('GET', 'narration/tracks'),
  postNarrationLipsync: route('POST', 'narration/lipsync'),
  postNarrationRealign: route('POST', 'narration/realign', { dir: 'string' }),
  postNarrationDelete: route('POST', 'narration/delete', { 'dir?': 'string', 'dry?': 'boolean' }),
  postNarrationDialogue: route('POST', 'narration/dialogue', { 'from?': 'integer', 'to?': 'integer', 'only?': 'string', 'force?': 'boolean', 'slide?': 'integer', 'beat?': 'integer', 'turn?': 'integer' }),
  postAgent: route('POST', 'agent', {
    prompt: 'string', 'agent?': 'string', 'message?': 'string', 'slide?': 'string-or-number',
    'offer?': 'boolean', 'place?': 'string', 'review?': 'boolean', 'rule?': 'string', 'explain?': 'boolean',
    'follow?': 'object',
  }),
  postDesignSystemMigrate: route('POST', 'design-system/migrate', {
    ref: 'string', 'agent?': 'string', 'offer?': 'boolean', 'place?': 'string',
  }),
  postCheckFix: route('POST', 'check/fix', {
    rule: 'string', 'slide?': 'integer', 'all?': 'boolean', 'ref?': 'string', 'agent?': 'string',
    'review?': 'boolean', 'edits?': 'array',
  }),
  postAgentStop: route('POST', 'agent/stop'),
  postAgentPrefer: route('POST', 'agent/prefer', { agent: 'string' }),
  postAgentUnrestricted: route('POST', 'agent/unrestricted', { agent: 'string', 'on?': 'boolean' }),
  postAgentTrustFolder: route('POST', 'agent/trust-folder', { 'trust?': 'boolean' }),
  postAgentModel: route('POST', 'agent/model', { agent: 'string', 'model?': 'string', 'task?': 'string' }),
  postEnhance: route('POST', 'enhance', {
    'slides?': 'string-or-array', 'agent?': 'string', 'kind?': 'string', 'passage?': 'object',
  }),
  postRewrite: route('POST', 'rewrite', {
    'slides?': 'string-or-array', 'agent?': 'string', 'tool?': 'string', 'instruction?': 'string',
  }),
  postReview: route('POST', 'review', { 'agent?': 'string' }),
  getReview: route('GET', 'review'),
  getUpstream: route('GET', '/deck/upstream', null, 'upstream'),
  postUpstreamCheck: route('POST', '/deck/upstream/check', null, 'upstream'),
  postUpstreamPull: route('POST', '/deck/upstream/pull', null, 'pullArmed'),

  // edit-slides
  postSlideNotes: route('POST', 'slide/notes', { slide: 'integer', text: 'string', 'from?': 'string' }),
  postSlideSources: route('POST', 'slide/sources', { slide: 'integer', 'facts?': 'array', 'links?': 'array' }),
  postTimings: route('POST', 'timings', { timings: 'array' }),
  postSlideLayout: route('POST', 'slide/layout', {
    slide: 'integer', 'layout?': 'string', 'quiet?': 'boolean', 'from?': 'string',
  }),
  postSlideTemplate: route('POST', 'slide/template', {
    slide: 'integer', template: 'string-or-null', 'insert?': 'boolean', 'layout?': 'string',
  }),
  postSlideHidden: route('POST', 'slide/hidden', { slide: 'integer', hidden: 'boolean' }),
  postSlideAttr: route('POST', 'slide/attr', {
    'slide?': 'integer', 'set?': 'object', 'edits?': 'array', 'quiet?': 'boolean', 'from?': 'string',
  }),
  getFind: route('GET', 'find'),
  postReplace: route('POST', 'replace', {
    find: 'string', replace: 'string', expect: 'integer', 'opts?': 'object', 'only?': 'array',
  }),
  postSlideFace: route('POST', 'slide/face', {
    'slides?': 'integer-or-array', 'face?': 'string', 'atBeat?': 'integer',
  }),
  postNarration: route('POST', 'narration', {
    'files?': 'string-or-object-or-array', 'ext?': 'string', 'segments?': 'boolean', 'label?': 'string',
  }),
  getElementSource: route('GET', 'element/source'),
  postElementRemove: route('POST', 'element/remove', {
    slide: 'integer', 'index?': 'integer', 'path?': 'path', 'tag?': 'string', 'quiet?': 'boolean',
    'from?': 'string', 'items?': 'array', 'paths?': 'array',
  }),
  postElementPaste: route('POST', 'element/paste', {
    slide: 'integer', 'index?': 'integer', 'path?': 'path', html: 'string', 'quiet?': 'boolean',
    'from?': 'string',
  }),
  getSlideSource: route('GET', 'slide/source'),
  getSlideTemplatePreview: route('GET', 'slide/template/preview'),
  postElementContent: route('POST', 'element/content', {
    slide: 'integer', index: 'integer', html: 'string', 'quiet?': 'boolean', 'from?': 'string',
  }),
  postElementEffect: route('POST', 'element/effect', {
    slide: 'integer', index: 'integer', 'effect?': 'string', 'path?': 'path', 'tag?': 'string',
  }),
  postElementBuild: route('POST', 'element/build', {
    slide: 'integer', index: 'integer', 'path?': 'path', 'tag?': 'string', 'effect?': 'string',
    'stay?': 'boolean', 'self?': 'boolean', 'animate?': 'string', 'drawStops?': 'string-or-array',
    'drawSpeed?': 'string-or-number', 'travelMs?': 'string-or-number', 'arrive?': 'string',
    'repeat?': 'boolean', 'quiet?': 'boolean', 'from?': 'string',
  }),
  postElementMove: route('POST', 'element/move', {
    slide: 'integer', 'index?': 'integer', 'to?': 'integer', 'tag?': 'string', 'path?': 'path',
    'quiet?': 'boolean', 'from?': 'string', 'items?': 'array', 'dir?': 'integer',
  }),
  postElementOrder: route('POST', 'element/order', {
    slide: 'integer', index: 'integer', 'path?': 'path', 'tag?': 'string', 'to?': 'integer',
    'groups?': 'array', 'quiet?': 'boolean', 'from?': 'string',
  }),
  postElementGroup: route('POST', 'element/group', {
    slide: 'integer', index: 'integer', op: ['group', 'ungroup', 'mark'], 'paths?': 'array', 'path?': 'path',
    'tag?': 'string', 'groups?': 'array', 'quiet?': 'boolean', 'from?': 'string',
  }),
  postElementDuplicate: route('POST', 'element/duplicate', {
    slide: 'integer', 'index?': 'integer', 'path?': 'path', 'tag?': 'string', 'quiet?': 'boolean',
    'from?': 'string', 'items?': 'array',
  }),
  postElementJoin: route('POST', 'element/join', { slide: 'integer', items: 'array', html: 'string' }),
  postElementStyle: route('POST', 'element/style', {
    'slide?': 'integer', 'index?': 'integer', 'edits?': 'array', 'concept?': 'string', 'quiet?': 'boolean',
    'from?': 'string', 'echo?': 'boolean', 'items?': 'array',
  }),
  postElementConcept: route('POST', 'element/concept', {
    slide: 'integer', index: 'integer', 'path?': 'path', 'tag?': 'string', 'concept?': 'string',
  }),
  postElementConcepts: route('POST', 'element/concepts', {
    items: 'array', 'concept?': 'string', 'quiet?': 'boolean', 'from?': 'string',
  }),
  postElementText: route('POST', 'element/text', {
    slide: 'integer', index: 'integer', 'path?': 'path', 'tag?': 'string', 'was?': 'string', 'text?': 'string',
    'lines?': 'array', 'quiet?': 'boolean', 'from?': 'string',
  }),
  postElementGeometry: route('POST', 'element/geometry', {
    slide: 'integer', index: 'integer', edits: 'array', 'quiet?': 'boolean', 'from?': 'string',
  }),
  postElementCanvas: route('POST', 'element/canvas', {
    slide: 'integer', index: 'integer', 'path?': 'path', 'tag?': 'string', 'viewBox?': 'string',
    'width?': 'string-or-number', 'height?': 'string-or-number', 'quiet?': 'boolean', 'from?': 'string',
  }),
  postElementShape: route('POST', 'element/shape', {
    slide: 'integer', index: 'integer', 'path?': 'path', 'tag?': 'string', op: ['add', 'duplicate'],
    'kind?': 'string', 'at?': 'object', 'by?': 'object', 'paths?': 'array', 'quiet?': 'boolean',
    'from?': 'string',
  }),
  postElementConnector: route('POST', 'element/connector', {
    slide: 'integer', index: 'integer',
    op: ['add', 'reconnect', 'detach', 'route', 'arrows', 'reverse', 'label', 'token'], 'path?': 'path',
    'tag?': 'string', 'wire?': 'object', 'geometry?': 'object', 'nodes?': 'object', 'end?': ['from', 'to'],
    'node?': 'object', 'at?': 'object', 'text?': 'string', 'route?': ['straight', 'elbow', 'curve'],
    'arrows?': ['none', 'end', 'both'], 'quiet?': 'boolean', 'from?': 'string',
  }),
  postConcepts: route('POST', 'concepts', { concepts: 'array', 'quiet?': 'boolean', 'from?': 'string' }),
  postSlide: route('POST', 'slide', {
    op: 'string', slide: 'integer', 'to?': 'integer', 'kind?': 'string', 'section?': 'string',
    'quiet?': 'boolean', 'from?': 'string',
  }),
  postAsset: route('POST', 'asset'),
  getCasts: route('GET', 'casts'),
  postElementImage: route('POST', 'element/image', {
    slide: 'integer', 'index?': 'integer', 'path?': 'path', src: 'string', 'alt?': 'string',
    'more?': 'boolean',
  }),
  postElementInsert: route('POST', 'element/insert', {
    slide: 'integer', 'index?': 'integer', 'path?': 'path', kind: 'string', 'words?': 'string',
    'with?': 'object', 'quiet?': 'boolean', 'from?': 'string',
  }),
  postElementPicture: route('POST', 'element/picture', {
    slide: 'integer', index: 'integer', 'path?': 'path', 'tag?': 'string', 'width?': 'string-or-number',
    'alt?': 'string', 'src?': 'string', 'caption?': 'string', 'quiet?': 'boolean', 'from?': 'string',
  }),
  postElementOptions: route('POST', 'element/options', {
    slide: 'integer', index: 'integer', 'path?': 'path', 'tag?': 'string', 'set?': 'object',
    'quiet?': 'boolean', 'from?': 'string',
  }),
  postElementTurn: route('POST', 'element/turn', {
    slide: 'integer', index: 'integer', 'path?': 'path', 'tag?': 'string', 'op?': 'string', 'value?': 'string',
    'quiet?': 'boolean', 'from?': 'string',
  }),
  postSlideBackground: route('POST', 'slide/background', {
    slide: 'integer', 'src?': 'string', 'take?': 'object', 'quiet?': 'boolean', 'from?': 'string',
  }),
  postSlideBuilds: route('POST', 'slide/builds', {
    slide: 'integer', groups: 'array', 'quiet?': 'boolean', 'from?': 'string',
  }),

  // edit-look
  postTheme: route('POST', 'theme', { theme: 'string', 'quiet?': 'boolean', 'from?': 'string' }),
  postBrandThemes: route('POST', 'brand-themes', { only: 'boolean', 'quiet?': 'boolean', 'from?': 'string' }),
  getConfig: route('GET', 'config'),
  postConfig: route('POST', 'config', { 'set?': 'object', 'title?': 'string' }),
  getThemeBrowse: route('GET', 'theme/browse'),
  postThemeAdd: route('POST', 'theme/add', { ref: 'string' }),
  postThemeMark: route('POST', 'theme/mark', { ref: 'string', 'marked?': 'boolean', 'quiet?': 'boolean' }),
  getDesignSystemBrowse: route('GET', 'design-system/browse'),
  postDesignSystemMark: route('POST', 'design-system/mark', {
    ref: 'string', 'used?': 'boolean', 'marked?': 'boolean', 'recommended?': 'boolean', 'apply?': 'boolean',
    'quiet?': 'boolean',
  }),
  postDesignSystemApply: route('POST', 'design-system/apply', { ref: 'string' }),
  getFontBrowse: route('GET', 'font/browse'),
  postFontMark: route('POST', 'font/mark', {
    ref: 'string', 'used?': 'boolean', 'marked?': 'boolean', 'use?': 'boolean', 'quiet?': 'boolean',
  }),
  postMarketplaceAdd: route('POST', 'marketplace/add', { 'ref?': 'string', 'spec?': 'string', 'confirm?': 'boolean' }),
  getMarketplaces: route('GET', 'marketplaces'),
  postMarketplaceCheck: route('POST', 'marketplace/check', { 'name?': 'string' }),
  postMarketplaceUpdate: route('POST', 'marketplace/update', { 'name?': 'string' }),
  getMarketplaceAutoCheck: route('GET', 'marketplace/auto-check'),
  postMarketplaceAutoCheck: route('POST', 'marketplace/auto-check', {
    'dismiss?': 'string', 'remote?': 'string', 'asked?': 'boolean', 'on?': 'boolean',
  }),

  // edit-handover. The handler validates theme and gen together and reports
  // the accepted forms, including the rule that only one can be supplied.
  postExport: route('POST', 'export', {
    'kind?': 'string', 'module?': 'object', 'format?': 'string',
    'quality?': 'string', 'render?': 'string', 'narration?': 'string', 'slides?': 'string',
    'silent?': 'boolean', 'face?': 'string', 'character?': 'string', 'subtitles?': 'string',
    'synthesize?': 'object', 'allowStale?': 'boolean', 'fix?': 'boolean', 'audio?': 'string',
  }),
  getExportStatus: route('GET', 'export/status'),
  postExportStop: route('POST', 'export/stop'),
  getExportEstimate: route('GET', 'export/estimate'),
  getExportVideoName: route('GET', 'export/video-name'),
  getInspect: route('GET', 'inspect'),
  getCheck: route('GET', 'check'),
  getPublishPlan: route('GET', 'publish/plan'),
  postPublish: route('POST', 'publish', { 'theme?': 'string' }),

  // edit-git
  getCommit: route('GET', 'commit'),
  postCommit: route('POST', 'commit', { 'message?': 'string' }),
  postCommitSubject: route('POST', 'commit/subject'),
  postCommitDismiss: route('POST', 'commit/dismiss'),
  postCommitPlan: route('POST', 'commit/plan'),
  postCommitSplit: route('POST', 'commit/split', { commits: 'array', 'base?': 'string' }),
  postCommitTag: route('POST', 'commit/tag', { name: 'string' }),
  postCommitPush: route('POST', 'commit/push', { 'tags?': 'boolean' }),
  getHistory: route('GET', 'history'),
  getHistoryAt: route('GET', 'history/at'),
  getHistoryChanges: route('GET', 'history/changes'),
  postRestore: route('POST', 'restore', { ref: 'string' }),

  // edit-open
  getEditor: route('GET', 'editor'),
  postEditor: route('POST', 'editor', { 'editor?': 'string', 'template?': 'string' }),
  postOpen: route('POST', 'open', { slide: 'integer', 'index?': 'integer', 'path?': 'path', 'tag?': 'string' }),

  // fix-review
  getCandidate: route('GET', 'candidate'),
  getCandidateAt: route('GET', 'candidate/at'),
  postCandidateApply: route('POST', 'candidate/apply', { id: 'string', 'take?': 'array', 'rejected?': 'array' }),
  postCandidateDiscard: route('POST', 'candidate/discard', { id: 'string' }),
  postCandidateAdjust: route('POST', 'candidate/adjust', { id: 'string', key: 'string', comment: 'string' }),

  // deck-routes
  getPing: route('GET', '/deck/ping'),
  getEvents: route('GET', '/deck/events'),

  // edit-translate
  getTranslations: route('GET', 'translations'),
  getTranslationSlide: route('GET', 'translation/slide'),
  postTranslate: route('POST', 'translate', { to: 'string', 'slides?': 'string-or-array', 'agent?': 'boolean' }),
  postTranslateStop: route('POST', 'translate/stop'),
  postTranslationReviewed: route('POST', 'translation/reviewed', { slide: 'integer' }),

  // review
  getReviewComments: route('GET', '/deck/review/comments'),
  postReviewComments: route('POST', '/deck/review/comments', {
    'op?': ['anchor', 'resolve', 'reopen', 'delete'], 're?': 'string', 'slide?': 'string-or-number',
    'title?': 'string', 'fp?': 'string', 'who?': 'string', 'body?': 'string', 'anchor?': 'object',
  }),
  postReviewSubmit: route('POST', '/deck/review/submit'),
});

/** Wire-method and pathname pair used by the server dispatcher. */
export const routeKey = ({ method, path }) => method + ' ' + path;

// Phone and bridge routes are streamed or handled by their respective relays.
export const EDIT_RELAY_PATHS = Object.freeze({
  lipSync: '/deck/lipsync',
  phonePosition: '/deck/remote/pos',
  phoneQr: '/deck/remote/qr.svg',
});
