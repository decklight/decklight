// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { Linter } from 'eslint';

const root = fileURLToPath(new URL('../', import.meta.url));

function* modules(dir) {
  for (const entry of readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const filename = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* modules(filename);
    else if (/\.[cm]?js$/.test(filename)) yield filename;
  }
}

function checkBoundary(dir) {
  const shared = dir === 'shared';
  const linter = new Linter({ cwd: root });
  const imports = {
    create(context) {
      const check = ({ source }) => {
        if (!source) return;
        const specifier = source.value;
        if (typeof specifier !== 'string') {
          context.report({ node: source, message: 'Use a literal module specifier so the boundary can be checked.' });
          return;
        }
        const relative = specifier.startsWith('./') || specifier.startsWith('../');
        const target = relative && path.relative(root, path.resolve(path.dirname(context.filename), specifier));
        const folder = relative ? target.split(path.sep)[0] : specifier.replace(/^\//, '').split('/')[0];
        const allowed = shared ? relative && folder === 'shared' : folder !== 'cli' && folder !== 'tools';
        if (!allowed) context.report({ node: source, message: dir + ' cannot import ' + specifier });
      };
      const checkRoute = (node) => {
        const value = node.value?.cooked ?? node.value;
        if (typeof value === 'string' && value.includes('/deck/edit/')) {
          context.report({ node, message: 'Use a named route from shared/edit-routes.mjs.' });
        }
      };
      return {
        ...(!shared && { Literal: checkRoute, TemplateElement: checkRoute }),
        ImportDeclaration: check,
        ImportExpression: check,
        ExportNamedDeclaration: check,
        ExportAllDeclaration: check,
      };
    },
  };
  const config = {
    plugins: { boundary: { rules: { imports } } },
    rules: {
      'boundary/imports': 'error',
      ...(shared && { 'no-restricted-globals': ['error', {
        globals: ['window', 'document', 'process'], checkGlobalObject: true, globalObjects: ['self'],
      }] }),
    },
  };
  const files = [...modules(dir)];
  assert.ok(files.length, 'expected modules under ' + dir);
  const failures = files.flatMap((file) => {
    const filename = path.join(root, file);
    const messages = linter.verify(readFileSync(filename, 'utf8'), config, { filename });
    return messages.map(({ line, column, message }) => [file, line, column, message].join(':'));
  });
  assert.deepEqual(failures, [], failures.join('\n'));
}

test('shared modules only import from shared and use no browser or Node globals', () => checkBoundary('shared'));
test('browser code uses shared routes and never imports the Node CLI or tools', () => checkBoundary('src'));
