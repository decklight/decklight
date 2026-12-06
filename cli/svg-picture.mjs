// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// An SVG on a slide is a picture (SPEC PRESENTING_EDITING, pictures).
//
// An SVG is also a document: shown through `<img>` it is inert, which is how a
// deck uses it, but its own URL opened directly would run whatever it carries,
// on the deck's origin. So every server that answers an SVG sends it with a
// policy that allows no script, and the editor saves only an SVG that carries
// none to begin with.

import { executableAttributes } from './audit.mjs';

/** Headers for any `.svg` a decklight server answers: no script, no sniffing. */
export const SVG_PICTURE_HEADERS = Object.freeze({
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
  'x-content-type-options': 'nosniff',
});

/**
 * Why `svg` is not a picture, or null when it is one. Refused: a script
 * element, a `foreignObject` (an HTML document inside the picture), and what
 * `executableAttributes` names (an event-handler attribute, a `javascript:`
 * URL, an inline document).
 */
export function svgNotAPicture(svg) {
  if (/<script[\s/>]/i.test(svg) || /<[a-z][\w.-]*:script[\s/>]/i.test(svg)) return 'a script';
  if (/<(?:[a-z][\w.-]*:)?foreignObject[\s/>]/i.test(svg)) return 'a foreignObject';
  const found = executableAttributes(svg);
  return found.length ? found[0].kind : null;
}
