// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

export const XML_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export const TEXT_ENTITIES = { ...XML_ENTITIES, nbsp: '\u00a0' };
export const URL_ENTITIES = { ...XML_ENTITIES, colon: ':', semi: ';', tab: '\t', newline: '\n' };

/**
 * Decode once. Invalid Unicode is retained unless a URL inspection drops it.
 * @param {unknown} value
 * @param {{named?: Record<string, string>, optionalNumericSemicolon?: boolean, invalid?: string, caseSensitive?: boolean}} [options]
 */
export function decodeHtmlEntities(value, {
  named = XML_ENTITIES, optionalNumericSemicolon = false, invalid, caseSensitive = false,
} = {}) {
  const pattern = optionalNumericSemicolon
    ? /&(#x[0-9a-f]+;?|#\d+;?|[a-z][a-z0-9]*;)/gi
    : /&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi;
  return String(value ?? '').replace(pattern, (match, ref) => {
    const name = (caseSensitive ? ref : ref.toLowerCase()).replace(/;$/, '');
    if (name[0] !== '#') return Object.hasOwn(named, name) ? named[name] : match;
    const code = /^#x/i.test(name) ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
      ? String.fromCodePoint(code) : invalid ?? match;
  });
}
