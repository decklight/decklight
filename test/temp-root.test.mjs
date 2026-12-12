// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// test/temp-root.mjs: a run's scratch goes in one directory, and the
// directory goes when the run does. Each case is a real child process, since
// what is tested is what happens at its exit.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmp } from './helpers.mjs';

const MODULE = new URL('temp-root.mjs', import.meta.url).href;

// A child whose own temp folder is `base`, as if this were the machine's.
function run(base, code, extra = {}) {
  const env = { ...process.env, TEMP: base, TMP: base, TMPDIR: base };
  delete env.DECKLIGHT_TEST_TEMP;
  Object.assign(env, extra);
  return execFileSync(process.execPath, ['--input-type=module', '-e', code], { env, encoding: 'utf8' });
}

test('the run gets its own directory, the process and its children write there, and it goes at exit', (t) => {
  const base = tmp('temp-root', t);
  const out = run(base, `
    import { tempRoot } from ${JSON.stringify(MODULE)};
    import { tmpdir } from 'node:os';
    import { execFileSync } from 'node:child_process';
    import { mkdtempSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    writeFileSync(join(mkdtempSync(join(tmpdir(), 'leak-')), 'f'), 'x');
    const child = execFileSync(process.execPath, ['-e', 'process.stdout.write(require("os").tmpdir())'], { encoding: 'utf8' });
    console.log(JSON.stringify({ tempRoot, here: tmpdir(), child }));`);
  const { tempRoot, here, child } = JSON.parse(out);
  assert.equal(here, tempRoot);
  assert.equal(child, tempRoot, 'a child process inherits it');
  assert.ok(tempRoot.startsWith(base));
  assert.equal(existsSync(tempRoot), false, 'removed at exit, with what was left in it');
});

test('a nested entry point shares the outer run\'s directory and does not remove it', (t) => {
  const base = tmp('temp-root', t);
  const outer = join(base, 'outer');
  mkdirSync(outer);
  const out = run(base, `import { tempRoot } from ${JSON.stringify(MODULE)}; console.log(tempRoot);`,
    { DECKLIGHT_TEST_TEMP: outer });
  assert.equal(out.trim(), outer);
  assert.equal(existsSync(outer), true);
});

test('keepTempRoot leaves the directory for a post-mortem, and says where', (t) => {
  const base = tmp('temp-root', t);
  const out = run(base, `import { tempRoot, keepTempRoot } from ${JSON.stringify(MODULE)}; keepTempRoot();`);
  const kept = /kept the run's temp directory: (.+)/.exec(out)?.[1].trim();
  assert.ok(kept && existsSync(kept), out);
});

test('a run killed before its exit handler is swept by the next one, a live one is not', (t) => {
  const base = tmp('temp-root', t);
  const dead = join(base, 'decklight-run-999999999-abc');   // no such pid
  const live = join(base, `decklight-run-${process.pid}-abc`);
  for (const d of [dead, live]) { mkdirSync(d); writeFileSync(join(d, 'f'), 'x'); }
  run(base, `import ${JSON.stringify(MODULE)};`);
  assert.equal(existsSync(dead), false);
  assert.equal(existsSync(live), true);
});
