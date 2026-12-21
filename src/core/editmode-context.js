// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The context the editor's modules share (editmode.js builds the one object).
//
// createEditMode was one closure; its sections are modules now, each a factory
// handed this context and nothing else. A module reads another's state and
// calls another's functions through it, never by closure, so what a module
// depends on is what it names here. Every member is a getter on the object
// editmode.js builds: state is read live, and a member a later module answers
// with is there once that module is created (nothing reads one before the
// probe answers, which is after all of them are).
//
// Types only: nothing imports this file at run time.

/**
 * @typedef {object} EditContext
 * From createEditMode itself (its arguments, and what stays in editmode.js):
 * @property {*} actionToast
 * @property {Array} agentAsks state, read live
 * @property {*} agentBusy state, read live
 * @property {Function} captionsOn
 * @property {*} choiceCard
 * @property {Function} commit
 * @property {*} debugLog
 * @property {Function} debugReload
 * @property {Function} deckHistory
 * @property {Array} editAgents state, read live
 * @property {boolean} editAvailable state, written from outside its owner
 * @property {string} editBase state, read live
 * @property {Function} errText
 * @property {*} instance
 * @property {import('./runtime.js').Runtime} runtime
 * @property {Function} knownConcepts
 * @property {boolean} locked state, written from outside its owner
 * @property {Function} notesDraft
 * @property {boolean} noTrust state, read live
 * @property {*} openTrackVoice
 * @property {*} overlays
 * @property {string} PAGE_ID
 * @property {*} paintAsks state, written from outside its owner
 * @property {*} preferredAgent state, written from outside its owner
 * @property {Function} previewQuery
 * @property {*} printMode
 * @property {boolean} probed state, read live
 * @property {*} progress
 * @property {Function} renderTheme
 * @property {*} root
 * @property {string} SAID_KEY
 * @property {boolean} served state, read live
 * @property {*} speak
 * @property {*} toast
 * @property {*} toggleCaptions
 * @property {Function} writeFetch
 * @property {Function} writesSettled
 *
 * From createAgentChip (editmode-agent.js):
 * @property {Function} paintAgentChip
 *
 * From createCommitWindow (editmode-commit.js):
 * @property {*} checkOpen state, written from outside its owner
 * @property {Function} closeCommit
 * @property {*} commitNow state, written from outside its owner
 * @property {Function} openCommit
 * @property {Function} paintCommitChip
 * @property {Function} paintSlideNum
 *
 * From createLock (editmode-lock.js):
 * @property {Function} cannot
 * @property {Set} lockListeners
 * @property {Function} paintLockChip
 * @property {Function} setLocked
 * @property {Function} toggleLock
 *
 * From createReloadHandling (editmode-reload.js):
 * @property {Function} fileChanged
 * @property {boolean} offline state, read live
 * @property {number} OFFLINE_GRACE_MS
 * @property {number} offlineTimer state, written from outside its owner
 * @property {Function} reloadWhenSafe
 * @property {Function} setOffline
 *
 * From createFixGlue (editmode-fixes.js):
 * @property {Function} commitDraftAfterReload
 * @property {Function} fixReview
 * @property {Function} toggleAskReview
 * @property {Function} toggleFixReview
 *
 * From createAgentPanel (editmode-agent.js):
 * @property {Function} agentDock
 * @property {*} agentEl state, read live
 * @property {Function} migrateDesignSystem
 * @property {Function} mountTypingCard
 * @property {Function} postAgentJob
 * @property {Function} rememberAgentOpen
 * @property {Function} reopenAgentAsk
 * @property {Function} toggleAgentAsk
 * @property {Function} typingCard
 * @property {Function} withFolderTrust
 *
 * From createNotesEditor (editmode-notes.js):
 * @property {Function} cycleNotesQuiet
 * @property {*} editEl state, read live
 * @property {Function} editNotesFor
 * @property {Set} notesClosed
 * @property {Function} notesDock
 * @property {*} notesPassage state, read live
 * @property {Function} notesQuiet
 * @property {Function} notesQuietLabel
 * @property {boolean} notesReadOnly state, read live
 * @property {*} notesRefresh state, read live
 * @property {*} notesSave state, read live
 * @property {Function} patchNotes
 * @property {Function} reopenNotes
 * @property {Function} toggleEditor
 *
 * From createElementMenu (editmode-element.js):
 * @property {*} addContent state, written from outside its owner
 * @property {*} buildEdit state, written from outside its owner
 * @property {*} canvas state, written from outside its owner
 * @property {*} clipboardOps state, written from outside its owner
 * @property {Function} closeElementMenu
 * @property {Function} commitRemove
 * @property {Function} conceptTarget
 * @property {*} conceptTools state, written from outside its owner
 * @property {*} conversationMenu state, written from outside its owner
 * @property {Function} duplicateElement
 * @property {*} editConcepts state, written from outside its owner
 * @property {Set} elementEditListeners
 * @property {boolean} elementEditOn state, read live
 * @property {*} elementMove state, written from outside its owner
 * @property {Function} elementTargetOf
 * @property {*} inspectHook state, written from outside its owner
 * @property {*} menuEl state, read live
 * @property {Array} menuRows state, read live
 * @property {number} menuSel state, read live
 * @property {*} menuTarget state, read live
 * @property {Function} openElementMenu
 * @property {*} openInEditor state, written from outside its owner
 * @property {*} pictures state, written from outside its owner
 * @property {Function} postConcept
 * @property {Function} saveStyles
 * @property {Function} selectElementRow
 * @property {*} selectionOf state, written from outside its owner
 * @property {*} several state, written from outside its owner
 * @property {*} shapes state, written from outside its owner
 * @property {*} slideRowsOf state, written from outside its owner
 * @property {*} styleClip state, written from outside its owner
 * @property {Function} syncEditing
 * @property {*} tableRows state, written from outside its owner
 * @property {*} turnInto state, written from outside its owner
 * @property {Function} undoToast
 * @property {Function} writeConcepts
 *
 * From createSlideOps (editmode-slideops.js):
 * @property {Function} chooseNewSlide
 * @property {string} LIVE
 * @property {string[][]} NEW_SLIDE_KINDS
 * @property {Set} slideAddedListeners
 * @property {Function} slideOp
 *
 * From createContentEditor (editmode-content.js):
 * @property {*} inspectorOpen state, written from outside its owner
 * @property {Function} openElementContentEditor
 * @property {Function} reopenContentEditor
 *
 * From createHistoryOverlay (editmode-history.js):
 * @property {Function} closeRestore
 * @property {Function} openHistory
 * @property {Function} pushTagsOn
 * @property {Array} restoreRows state, read live
 * @property {Function} setPushTags
 *
 * From createWizard (editmode-wizard.js):
 * @property {Function} openWizard
 *
 * From createHandover (editmode-handover.js):
 * @property {Function} armMark
 * @property {Function} bundleEstimate
 * @property {boolean} enhanceBusy state, written from outside its owner
 * @property {*} exportBusy state, written from outside its owner
 * @property {Function} exportDeck
 * @property {number} exportRevision state, written from outside its owner
 * @property {*} markArmed state, read live
 * @property {Function} markConfirmed
 * @property {Function} resumeHandover
 * @property {boolean} reviewBusy state, written from outside its owner
 * @property {Function} running
 * @property {Function} showExport
 * @property {string} STOP_HOW
 * @property {Function} stopRunning
 * @property {Function} syncExport
 *
 * From createScriptRewrite (editmode-rewrite.js):
 * @property {Set} enhanceEnded
 * @property {Function} enhanceEvent
 * @property {*} enhanceRun state, read live
 * @property {Function} enhanceScript
 * @property {Function} moduleOf
 * @property {Function} openWriting
 *
 * From createAgentReview (editmode-rewrite.js):
 * @property {Function} askAgent
 * @property {Function} explainAgent
 * @property {Function} fixFinding
 * @property {Function} fixProblem
 * @property {Function} loadReview
 * @property {object} review state, read live
 * @property {Function} reviewDeck
 * @property {Function} reviewEvent
 * @property {Set} reviewListeners
 * @property {*} reviewRun state, read live
 *
 * From createPublishing (editmode-publish.js):
 * @property {number} PUBLISH_ARM_MS
 * @property {Function} publishDeck
 * @property {Function} publishNow
 */

export {};
