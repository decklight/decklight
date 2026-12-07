// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

export const badRequest = (message = 'bad payload') => Object.assign(new Error(message), { status: 400 });

export function editError(error) {
  const code = error?.code;
  const status = code === 'STALE' ? 409 : code === 'E2BIG' ? 413
    : Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599 ? error.status : 500;
  const message = String(error?.message ?? error).split(/\r?\n/, 1)[0].trim();
  return { status, body: { ok: false, error: message || 'the edit server failed', ...(code === 'STALE' ? { code } : {}) } };
}
