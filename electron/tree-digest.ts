import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';

/** Streamed SHA-256 of one file. */
export async function sha256File(file: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(fs.createReadStream(file), hash);
  return hash.digest('hex');
}

/**
 * The digest of a folder, defined once for the app, the packaging script and the updater.
 * Walk without following symlinks. Per regular file one line `relPath\0sha256hex\n`; per symlink one line
 * `relPath\0link:target\n`; relPath uses `/`; folders give no line. Lines sort by relPath in code-unit order,
 * and the digest is the SHA-256 (hex) of the lines joined as UTF-8.
 * `hashFile` lets a caller answer from a cache; it gets the full path and the stat.
 */
export async function treeDigest(dir: string, hashFile: (file: string, stat: fs.Stats) => Promise<string> = file => sha256File(file)): Promise<string> {
  const entries: {rel: string; line: string}[] = [];
  const walk = async (current: string, prefix: string) => {
    for (const name of fs.readdirSync(current)) {
      const full = path.join(current, name), rel = prefix ? `${prefix}/${name}` : name;
      const stat = fs.lstatSync(full);
      if (stat.isSymbolicLink()) entries.push({rel, line: `${rel}\0link:${fs.readlinkSync(full)}\n`});
      else if (stat.isDirectory()) await walk(full, rel);
      else if (stat.isFile()) entries.push({rel, line: `${rel}\0${await hashFile(full, stat)}\n`});
    }
  };
  await walk(dir, '');
  entries.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return createHash('sha256').update(entries.map(e => e.line).join(''), 'utf8').digest('hex');
}
