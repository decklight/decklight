// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// How long things stay, by name. A toast's duration says why it stays that
// long; a change to "how long an error stays" is one line here.

/** Toast durations (ms), for `toast(text, TOAST.x)`. */
export const TOAST = Object.freeze({
  /** a one-word acknowledgement: "Copied", "Saved" */
  flash: 1400,
  /** a short confirmation the eye catches in passing */
  brief: 1800,
  /** a confirmation that names what it did */
  short: 2400,
  /** the default: one line to read */
  normal: 3200,
  /** a line with a hint in it */
  long: 4000,
  /** two clauses, or a hint the reader acts on */
  read: 5000,
  /** a full sentence of explanation */
  sentence: 6000,
  /** an error: the floor toast() raises any error to */
  error: 7000,
  /** a message the reader may need to come back to */
  linger: 8000,
  /** steps to follow */
  instructions: 9000,
});

/** Recurring timer values (ms). */
export const TIMER = Object.freeze({
  /** a toast or a panel row fading out before it is removed */
  fade: 260,
  /** a paused voice checking again whether it may go on */
  pausePoll: 150,
  /** the click a drag ends with, swallowed so it doesn't select */
  swallowClick: 350,
});
