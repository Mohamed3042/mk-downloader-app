import fs from 'node:fs';
import path from 'node:path';

export interface ExtensionDirInput {
  packaged: boolean;
  platform: 'win' | 'mac';
  /** `process.resourcesPath`, used when packaged. */
  resourcesPath: string;
  /** `app.getAppPath()`, used when not packaged. */
  appPath: string;
  userDataPath: string;
}

/** The folder shipped with the app: next to the install on Windows and in the bundle on macOS. Unpackaged it is the repo's `extension/`. */
export const bundledExtensionDir = (input: ExtensionDirInput) => input.packaged ? path.join(input.resourcesPath, 'extension') : path.join(input.appPath, 'extension');

/** The folder the person loads into the browser. Packaged macOS uses a copy in the user-data folder, because Chrome's folder picker cannot browse into an app bundle. */
export const extensionDir = (input: ExtensionDirInput) => input.packaged && input.platform === 'mac' ? path.join(input.userDataPath, 'extension') : bundledExtensionDir(input);

const manifestText = (dir: string) => { try { return fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'); } catch { return undefined; } };
const remove = (dir: string) => fs.rmSync(dir, {recursive: true, force: true});

/**
 * Makes the folder returned by `extensionDir` ready to read. Only the packaged macOS case does any work: it copies the bundled
 * folder when the copy is missing or its manifest differs, swaps by rename, and keeps an existing `pairing.json`.
 * Returns the folder to use; when the copy cannot be made it returns null instead of throwing. It never falls back to the bundle on
 * packaged macOS, because pairing.json would then be written into the signed app.
 */
export function prepareExtensionDir(input: ExtensionDirInput): string | null {
  const target = extensionDir(input), bundled = bundledExtensionDir(input);
  if (target === bundled) return target;
  const wanted = manifestText(bundled);
  if (wanted === undefined || manifestText(target) === wanted) return fs.existsSync(target) ? target : null;
  const fresh = `${target}.new`, old = `${target}.old`;
  try {
    fs.mkdirSync(input.userDataPath, {recursive: true});
    remove(fresh); remove(old);
    fs.cpSync(bundled, fresh, {recursive: true, filter: source => path.basename(source) !== 'pairing.json'});
    const key = path.join(target, 'pairing.json');
    if (fs.existsSync(key)) fs.copyFileSync(key, path.join(fresh, 'pairing.json'));
    if (fs.existsSync(target)) fs.renameSync(target, old);
    try { fs.renameSync(fresh, target); } catch (error) { if (fs.existsSync(old)) fs.renameSync(old, target); throw error; }
    remove(old);
    return target;
  } catch {
    remove(fresh);
    return fs.existsSync(target) ? target : null;
  }
}
