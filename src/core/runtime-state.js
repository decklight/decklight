// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// Both scripts belong to one page and must share the registries whose values
// can be written by one script and read by the other.
export function runtimeState(name, create) {
  const key = Symbol.for('decklight.runtime.' + name);
  return globalThis[key] ??= create();
}
