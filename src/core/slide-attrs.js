// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

export function applySlideAttrs(sec, set) {
  if (!sec || !set || typeof set !== 'object') return;
  for (const [name, value] of Object.entries(set)) {
    if (!/^data-[a-z-]+$/.test(name)) continue;
    if (value === null) sec.removeAttribute(name);
    else sec.setAttribute(name, value === true ? '' : String(value));
  }
}

/** How long a slider rests before what it says is written: the chart grid's QUIET_MS. */
