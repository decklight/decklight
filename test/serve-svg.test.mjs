// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// An SVG the deck server answers is a picture (SPEC PRESENTING_EDITING,
// pictures): whichever folder it comes from, it carries a policy that allows
// no script and is never sniffed as anything else. The same headers a
// design system's SVGs already had, from one shared constant.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { rmTemp } from './helpers.mjs';
import { staticFiles } from '../cli/serve.mjs';
import { SVG_PICTURE_HEADERS, svgNotAPicture } from '../cli/svg-picture.mjs';
import { listenLoadablePort } from '../cli/port-conflict.mjs';

const POLICY = "default-src 'none'; style-src 'unsafe-inline'";

async function served(t, opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'decklight-svg-'));
  t.after(() => rmTemp(dir));
  fs.writeFileSync(path.join(dir, 'deck.html'), '<!doctype html><div class="decklight"><section><h1>x</h1></section></div>\n');
  fs.mkdirSync(path.join(dir, 'assets'));
  fs.writeFileSync(path.join(dir, 'assets', 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>');
  fs.writeFileSync(path.join(dir, 'assets', 'photo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  const files = staticFiles(dir, { index: '/deck.html', ...opts });
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (!files(req, res, url)) { res.writeHead(405); res.end(); }
  });
  await listenLoadablePort(server);
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${server.address().port}`;
}

for (const [mode, opts] of [['write mode', {}], ['no-trust mode', { knownTypesOnly: true }]]) {
  test(`an SVG from the deck's folder is served as a picture that cannot script (${mode})`, async (t) => {
    const base = await served(t, opts);
    const r = await fetch(`${base}/assets/logo.svg`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'image/svg+xml');
    assert.equal(r.headers.get('content-security-policy'), POLICY);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.match(await r.text(), /<circle/, 'the bytes are the file\'s');

    const png = await fetch(`${base}/assets/photo.png`);
    assert.equal(png.status, 200);
    assert.equal(png.headers.get('content-security-policy'), null, 'only an SVG is a document that needs the policy');
    await png.arrayBuffer();
  });
}

test('the shared headers are the design-system ones, not a second copy', () => {
  assert.deepEqual({ ...SVG_PICTURE_HEADERS }, { 'content-security-policy': POLICY, 'x-content-type-options': 'nosniff' });
  assert.ok(Object.isFrozen(SVG_PICTURE_HEADERS));
  const src = fs.readFileSync(new URL('../cli/design-system-refs.mjs', import.meta.url), 'utf8');
  assert.ok(src.includes('SVG_PICTURE_HEADERS'), 'design-system-refs.mjs uses the shared constant');
  assert.ok(!src.includes("default-src 'none'"), 'and does not carry its own copy of the policy');
});

test('svgNotAPicture names what makes an SVG more than a picture', () => {
  assert.equal(svgNotAPicture('<svg><circle r="1"/></svg>'), null);
  assert.equal(svgNotAPicture('<svg><style>.a{fill:red}</style><text>onload= is prose</text></svg>'), null);
  assert.equal(svgNotAPicture('<svg><script>1</script></svg>'), 'a script');
  assert.equal(svgNotAPicture('<svg><x:script>1</x:script></svg>'), 'a script');
  assert.equal(svgNotAPicture('<svg><foreignObject/></svg>'), 'a foreignObject');
  assert.equal(svgNotAPicture('<svg onload="1"/>'), 'handler');
  assert.equal(svgNotAPicture('<svg><a href="javascript:1"/></svg>'), 'executable URL');
});
