// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

import { parentPort, workerData } from 'node:worker_threads';

const { name, args } = workerData;
const jobs = {
  async dirty(root, deckRel, also) {
    const { deckDirty } = await import('./commit-flow.mjs');
    const { slidesSinceHead } = await import('./commit-split.mjs');
    const { remoteState } = await import('./git.mjs');
    const dirty = deckDirty(root, deckRel, { also });
    return { dirty, slides: dirty.dirty ? slidesSinceHead(root, deckRel) : null, remote: remoteState(root) };
  },
  async snapshot(...args) {
    return (await import('./commit-flow.mjs')).snapshotWip(...args);
  },
  async remote(...args) {
    return (await import('./git.mjs')).remoteState(...args);
  },
  async files(...args) {
    return (await import('./git.mjs')).untrackedFiles(...args);
  },
  async where(root) {
    const { remoteState } = await import('./git.mjs');
    const { headTags } = await import('./commit-split.mjs');
    return { state: remoteState(root), tags: headTags(root) };
  },
  async history(deck, root) {
    const { deckHistory, decorateHistory } = await import('./restore.mjs');
    const { remoteState, unpushed } = await import('./git.mjs');
    const entries = decorateHistory(deckHistory(deck, root), deck, root);
    const remote = remoteState(root);
    const local = ['no-remote', 'ambiguous-remote'].includes(remote.state) ? null : unpushed(root);
    return { entries, remote, local };
  },
  async describe(payload, withoutAgent) {
    const { describeWorking } = await import('./commit-message.mjs');
    return describeWorking({ ...payload, ...(withoutAgent ? { resolve: () => null } : {}) });
  },
  async describeCommit(payload) {
    return (await import('./commit-message.mjs')).describeCommit(payload);
  },
  async plan(payload, withoutAgent) {
    const { planWorking } = await import('./commit-split.mjs');
    return planWorking({ ...payload, ...(withoutAgent ? { resolve: () => null } : {}) });
  },
  async split(payload) {
    return (await import('./commit-split.mjs')).commitPlan(payload);
  },
  async tag(root, name) {
    return (await import('./commit-split.mjs')).tagHead(root, name);
  },
  async reviewState(...args) {
    return (await import('./review-ref.mjs')).reviewState(...args);
  },
  async reviewPost(deck, settings, body) {
    const { createReviewRoutes } = await import('./review-routes.mjs');
    const lines = [];
    let record = null;
    const review = createReviewRoutes(deck, {
      ...settings, out: { write: (line) => lines.push(line) },
      onRecord: (...args) => { record = args; },
    });
    const result = review.post(body);
    return { result, record, lines };
  },
  async reviewSubmit(deck) {
    const { submitReview } = await import('./review-submit.mjs');
    const lines = [];
    const result = submitReview(deck, { out: { write: (line) => lines.push(line) } });
    return { result, lines };
  },
  async publish(argv) {
    process.env.GIT_TERMINAL_PROMPT = '0';
    return (await import('./publish.mjs')).publishMain(argv);
  },
  async estimate(deck, theme, chapter) {
    const { bundleMain } = await import('./bundle.mjs');
    const { CommandError } = await import('./util.mjs');
    const estimate = (extra) => bundleMain([deck, ...extra, ...(chapter == null ? [] : ['--module', chapter])], { estimate: true });
    try { return await estimate(theme ? ['--theme', theme] : []); }
    catch (error) {
      if (!theme || !(error instanceof CommandError)) throw error;
      return estimate([]);
    }
  },
};

try {
  const value = await jobs[name](...args);
  parentPort.postMessage({ value });
} catch (error) {
  parentPort.postMessage({ error: {
    message: error.message, name: error.name, code: error.code, stderr: error.stderr,
    status: error.status, stack: error.stack,
  } });
}
