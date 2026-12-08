// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

import { EDIT_ROUTES, routeKey } from '../shared/edit-routes.mjs';

export function checkEditRouteHandlers(handlers, enabled, definitions = EDIT_ROUTES) {
  const byKey = new Map();
  for (const [name, route] of Object.entries(definitions)) {
    if (route.when && !enabled[route.when]) continue;
    const key = routeKey(route);
    if (byKey.has(key)) throw new Error('duplicate editor route ' + name + ' (' + key + ')');
    if (typeof handlers.get(key) !== 'function') throw new Error('missing editor handler for ' + name + ' (' + key + ')');
    byKey.set(key, route);
  }
  for (const key of handlers.keys()) {
    if (!byKey.has(key)) throw new Error('editor handler has no route definition: ' + key);
  }
  return byKey;
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const kinds = {
  string: (v) => typeof v === 'string',
  number: (v) => typeof v === 'number' && Number.isFinite(v),
  integer: Number.isInteger,
  boolean: (v) => typeof v === 'boolean',
  null: (v) => v === null,
  object: isObject,
  array: Array.isArray,
  path: (v) => Array.isArray(v) && v.every(Number.isInteger),
};

/** The first invalid top-level field. Handlers check the nested values and edits. */
export function editBodyProblem(fields, payload) {
  if (!fields) return null;
  if (!isObject(payload)) return 'bad payload: the request body must be an object';
  for (const [field, type] of Object.entries(fields)) {
    const optional = field.endsWith('?');
    const key = optional ? field.slice(0, -1) : field;
    const value = Object.hasOwn(payload, key) ? payload[key] : undefined;
    if (value == null && optional) continue;
    if (value === undefined) return 'bad payload: ' + key + ' is required';
    const valid = Array.isArray(type) ? type.includes(value) : type.split('-or-').some((kind) => kinds[kind](value));
    if (!valid) {
      const expected = Array.isArray(type) ? type.join(', ') : type.replaceAll('-or-', ' or ');
      return 'bad payload: ' + key + ' must be ' + expected;
    }
  }
  return null;
}
