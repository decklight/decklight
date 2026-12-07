// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

import { Worker } from 'node:worker_threads';

/** Run compound CLI operations off the server thread, reusing their CLI code. */
export function editJob(name, ...args) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./edit-job-worker.mjs', import.meta.url), {
      workerData: { name, args }, execArgv: [],
    });
    worker.once('message', ({ value, error }) => {
      if (error) reject(Object.assign(new Error(error.message), error));
      else resolve(value);
    });
    worker.once('error', reject);
    worker.once('exit', (code) => reject(new Error('edit worker exited before replying (' + code + ')')));
  });
}

/** Serialize whole repository operations, including their index/ref updates. */
export function createGitQueue() {
  let tail = Promise.resolve();
  function run(task) {
    const result = tail.then(task);
    tail = result.catch(() => {});
    return result;
  }
  return { run, job: (name, ...args) => run(() => editJob(name, ...args)), idle: () => tail };
}
