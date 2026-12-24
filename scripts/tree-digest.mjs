import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
const sha = data => createHash('sha256').update(data).digest('hex');
// Digest of a folder, same definition as the engine's treeDigest: one line per regular file
// (relPath NUL sha256 LF) or symlink (relPath NUL "link:" target LF), '/' separators,
// directories give no line, symlinks are never followed, lines sorted by relPath in code-unit order.
export function treeDigest(root) {
  const lines = [];
  const walk = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix + entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) lines.push([rel, `${rel}\0link:${fs.readlinkSync(full)}\n`]);
      else if (entry.isDirectory()) walk(full, rel + '/');
      else if (entry.isFile()) lines.push([rel, `${rel}\0${sha(fs.readFileSync(full))}\n`]);
    }
  };
  walk(root, '');
  lines.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return sha(Buffer.from(lines.map(l => l[1]).join(''), 'utf8'));
}
