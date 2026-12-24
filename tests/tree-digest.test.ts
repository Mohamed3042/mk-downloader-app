import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
// @ts-ignore plain script module
import { treeDigest } from '../scripts/tree-digest.mjs';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

test('treeDigest hashes regular files and symlinks, sorted by path, ignoring directories', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mk-tree-'));
  try {
    fs.mkdirSync(path.join(root, 'sub'));
    fs.writeFileSync(path.join(root, 'b.txt'), 'bee');
    fs.writeFileSync(path.join(root, 'sub', 'a.txt'), 'ay');
    fs.mkdirSync(path.join(root, 'empty'));
    let expected = `b.txt\0${sha('bee')}\n` + `sub/a.txt\0${sha('ay')}\n`;
    try { fs.symlinkSync('b.txt', path.join(root, 'link')); expected = `b.txt\0${sha('bee')}\n` + `link\0link:b.txt\n` + `sub/a.txt\0${sha('ay')}\n`; } catch { /* no symlink right on this host */ }
    assert.equal(treeDigest(root), sha(expected));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
