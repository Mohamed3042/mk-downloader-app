import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { treeDigest as engineDigest } from '../electron/tree-digest';
// @ts-ignore The packaging script is plain JavaScript.
import { treeDigest as scriptDigest } from '../scripts/tree-digest.mjs';

const VECTOR = '3c831f2c8aa5bdb25a131ee7309c86fca7279e70adf6c4e7508b2f3ff1fa0d5c';

test('the packaging script and the engine give the same tree digest, equal to the known answer', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mk-digest-'));
  fs.writeFileSync(path.join(dir, 'a.txt'), 'hello');
  fs.mkdirSync(path.join(dir, 'sub'));
  fs.writeFileSync(path.join(dir, 'sub', 'b.bin'), Buffer.from([0, 1, 2]));
  assert.equal(scriptDigest(dir), VECTOR);
  assert.equal(await engineDigest(dir), VECTOR);
  fs.mkdirSync(path.join(dir, 'Z')); fs.writeFileSync(path.join(dir, 'Z', 'x'), 'x'); fs.writeFileSync(path.join(dir, 'a b.txt'), 'y');
  assert.equal(await engineDigest(dir), scriptDigest(dir));
  fs.rmSync(dir, {recursive: true});
});
