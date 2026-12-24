import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

test('the mac-universal tools target stops with a clear message off a Mac', { skip: process.platform === 'darwin' }, () => {
  const result = spawnSync(process.execPath, ['scripts/prepare-tools.mjs', 'mac-universal'], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /must run on a Mac/);
});

test('an unknown tools target is refused', () => {
  const result = spawnSync(process.execPath, ['scripts/prepare-tools.mjs', 'linux-x64'], { encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Unsupported target/);
});
