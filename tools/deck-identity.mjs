// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

/** The same spelling for a Windows file URL pathname and a native path. */
export function normalizeDeckPath(path) {
  const posix = String(path).replaceAll('\\', '/');
  return posix.replace(/^\/?([a-z]):(?=\/)/i, (_, drive) => drive.toUpperCase() + ':');
}
