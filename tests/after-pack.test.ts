import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { shouldCopyTools } = createRequire(import.meta.url)('../build/after-pack.cjs');

test('the Mac tools copy runs only for the final macOS app', () => {
  assert.equal(shouldCopyTools('win32', 'release/win-unpacked'), false);
  assert.equal(shouldCopyTools('darwin', 'release/mac-universal-x64-temp'), false);
  assert.equal(shouldCopyTools('darwin', 'release/mac-universal-arm64-temp'), false);
  assert.equal(shouldCopyTools('darwin', 'release/mac-universal'), true);
  assert.equal(shouldCopyTools('darwin', 'release/mac-arm64'), true);
});
