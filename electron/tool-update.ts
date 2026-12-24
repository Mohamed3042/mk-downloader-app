import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import { EventEmitter } from 'node:events';
import { execFile } from 'node:child_process';
import { Readable } from 'node:stream';
import { sha256File, treeDigest } from './tree-digest';
import type { EngineStatus } from '../src/types';
import { text } from './engine-text';

const RELEASES = 'https://github.com/yt-dlp/yt-dlp/releases';
export const ALLOWED_HOSTS = ['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com'];
export const MAX_ZIP_BYTES = 150 * 1024 * 1024;
const MAX_SUMS_BYTES = 1024 * 1024;
const MAX_REDIRECTS = 5;
const TAG = /^\d{4}\.\d{2}\.\d{2}(?:\.\d+)?$/;
const OUTDATED_COOLDOWN = 10 * 60 * 1000;
const SECURITY_BLOCKED = text('update-security-blocked');

type Platform = 'win' | 'mac';

/** A failure whose message is already plain enough to show. Anything else shows as a generic network sentence. */
export class UpdateError extends Error {}

// ---- Pure parts ----

/** The release tag in the Location header of `/releases/latest`, or undefined when it is not a release link. */
export function tagFromLocation(location: string | undefined): string | undefined {
  if (!location) return undefined;
  try {
    const url = new URL(location, `${RELEASES}/latest`);
    if (url.protocol !== 'https:' || url.hostname !== 'github.com') return undefined;
    const match = /^\/yt-dlp\/yt-dlp\/releases\/tag\/([^/]+)$/.exec(url.pathname);
    return match && TAG.test(match[1]) ? match[1] : undefined;
  } catch { return undefined; }
}
const parts = (tag: string) => TAG.test(tag.trim()) ? tag.trim().split('.').map(Number) : undefined;
/** Negative when a is older than b, 0 when equal, positive when newer; undefined when either is not a release tag. A missing part counts as 0. */
export function compareTags(a: string, b: string): number | undefined {
  const left = parts(a), right = parts(b);
  if (!left || !right) return undefined;
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference) return difference;
  }
  return 0;
}
/** True when `tag` is newer than `current`. A current version that cannot be read counts as older. */
export const isNewerTag = (tag: string, current: string) => { const result = compareTags(tag, current); return result === undefined ? parts(tag) !== undefined : result > 0; };
export const assetName = (platform: Platform) => platform === 'win' ? 'yt-dlp_win.zip' : 'yt-dlp_macos.zip';
/** The checksum on the line for `asset` in a `sha256sum`-style file. */
export function sumFor(sums: string, asset: string): string | undefined {
  for (const line of sums.split(/\r?\n/)) {
    const match = /^([0-9a-fA-F]{64})\s+\*?(.+?)\s*$/.exec(line);
    if (match && match[2] === asset) return match[1].toLowerCase();
  }
  return undefined;
}
/** HTTPS on one of GitHub's hosts. */
export function isAllowedUrl(value: string | URL): boolean {
  try { const url = typeof value === 'string' ? new URL(value) : value; return url.protocol === 'https:' && !url.username && !url.password && ALLOWED_HOSTS.includes(url.hostname); }
  catch { return false; }
}

// ---- Network ----

export interface HttpResponse { status: number; headers: Record<string, string | string[] | undefined>; body: Readable; abort(): void; }
/** One GET, no redirect following. Injected so tests need no network. */
export type HttpGet = (url: URL) => Promise<HttpResponse>;
export interface Network {
  /** The Location header of `/releases/latest`. */
  latestLocation(): Promise<string | undefined>;
  text(url: string, maxBytes: number): Promise<string>;
  download(url: string, file: string, maxBytes: number): Promise<void>;
}

const IDLE_MS = 30_000;
const DOWNLOAD_MS = 20 * 60 * 1000;
export const httpsGet: HttpGet = url => new Promise((resolve, reject) => {
  const request = https.get(url, {headers: {'User-Agent': 'MK-Downloader', Accept: '*/*'}}, response => resolve({status: response.statusCode || 0, headers: response.headers, body: response, abort: () => request.destroy()}));
  request.setTimeout(IDLE_MS, () => request.destroy(new Error('timeout')));
  request.on('error', reject);
});
const locationOf = (response: HttpResponse) => { const value = response.headers.location; return Array.isArray(value) ? value[0] : value; };

export function createNetwork(get: HttpGet = httpsGet): Network {
  /** Follows redirects, each hop checked against the allow-list. */
  async function open(start: string): Promise<HttpResponse> {
    let current = start;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (!isAllowedUrl(current)) throw new UpdateError(text('update-address-not-allowed'));
      const response = await get(new URL(current));
      if (response.status >= 300 && response.status < 400) {
        const next = locationOf(response);
        response.abort();
        if (!next) throw new UpdateError(text('update-bad-redirect'));
        current = new URL(next, current).toString();
        continue;
      }
      if (response.status !== 200) { response.abort(); throw new UpdateError(text('update-server-status', {status: response.status})); }
      return response;
    }
    throw new UpdateError(text('update-too-many-redirects'));
  }
  const tooBig = () => new UpdateError(text('update-too-big'));
  const declared = (response: HttpResponse) => { const raw = response.headers['content-length']; return Number(Array.isArray(raw) ? raw[0] : raw); };
  return {
    async latestLocation() {
      const response = await get(new URL(`${RELEASES}/latest`));
      response.abort();
      return response.status >= 300 && response.status < 400 ? locationOf(response) : undefined;
    },
    async text(url, maxBytes) {
      const response = await open(url);
      if (declared(response) > maxBytes) { response.abort(); throw tooBig(); }
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > maxBytes) { response.abort(); throw tooBig(); }
        chunks.push(Buffer.from(chunk));
      }
      return Buffer.concat(chunks).toString('utf8');
    },
    async download(url, file, maxBytes) {
      const response = await open(url);
      if (declared(response) > maxBytes) { response.abort(); throw tooBig(); }
      const out = fs.createWriteStream(file);
      let size = 0, failure: Error | undefined, fail!: (error: Error) => void;
      // One error listener for the whole download, raced against every wait, so a failed write can never leave the loop waiting.
      const failed = new Promise<never>((_, reject) => { fail = error => { if (failure) return; failure = error; response.abort(); response.body.destroy(error); reject(error); }; });
      failed.catch(() => {});
      out.on('error', fail);
      const timer = setTimeout(() => fail(new UpdateError(text('update-too-slow'))), DOWNLOAD_MS);
      try {
        for await (const chunk of response.body) {
          if (failure) throw failure;
          size += chunk.length;
          if (size > maxBytes) throw tooBig();
          if (!out.write(chunk)) await Promise.race([new Promise<void>(resolve => out.once('drain', resolve)), failed]);
        }
        if (failure) throw failure;
        await Promise.race([new Promise<void>(resolve => out.end(resolve)), failed]);
        if (failure) throw failure;
      } catch (error) {
        response.abort(); out.destroy();
        try { fs.unlinkSync(file); } catch { /* Nothing was written. */ }
        throw error;
      } finally {
        clearTimeout(timer);
        out.off('error', fail); out.on('error', () => {});
      }
    }
  };
}

// ---- Process steps (injected in tests) ----

const run = (file: string, args: string[], timeout: number) => new Promise<string>((resolve, reject) => {
  execFile(file, args, {timeout, windowsHide: true, maxBuffer: 1024 * 1024}, (error, stdout) => error ? reject(error) : resolve(String(stdout)));
});
/** `tar.exe` on Windows, `ditto` on macOS. Absolute paths, argument arrays, no shell. */
export const unpackZip = (platform: Platform) => async (zip: string, dir: string) => {
  fs.mkdirSync(dir, {recursive: true});
  if (platform === 'win') await run(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', zip, '-C', dir], 120_000);
  else await run('/usr/bin/ditto', ['-x', '-k', zip, dir], 120_000);
};
export const readVersion = async (exe: string) => (await run(exe, ['--ignore-config', '--version'], 60_000)).trim();
/** The executable and every .so/.dylib below `tree` (links are not followed), the files whose signature macOS checks. */
export function machoFiles(tree: string, exe: string): string[] {
  const files = [exe];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
      const file = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) walk(file);
      else if (entry.isFile() && /\.(so|dylib)$/.test(entry.name) && file !== exe) files.push(file);
    }
  };
  walk(tree);
  return files;
}
/** Keeps the upstream signature of every Mach-O file while `codesign -v` accepts it and ad-hoc signs the ones it refuses (as scripts/prepare-tools.mjs does). */
export async function signTree(exe: string, tree: string, codesign: (args: string[]) => Promise<unknown>) {
  fs.chmodSync(exe, 0o755);
  for (const file of machoFiles(tree, exe)) {
    try { await codesign(['-v', file]); }
    catch { await codesign(['--force', '--sign', '-', file]); }
  }
}
/** macOS only, before the digest is computed: chmod 755 the executable and repair signatures across the unpacked folder. Not run on Windows. */
export const signOnMac = (exe: string, tree: string = path.dirname(exe)) => signTree(exe, tree, args => run('/usr/bin/codesign', args, 30_000));

/** Every path below `dir` must stay inside it, and no symlink may point out. Nothing is followed. */
export function assertContained(dir: string) {
  const root = path.resolve(dir);
  const inside = (target: string) => { const relative = path.relative(root, target); return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative)); };
  const walk = (current: string) => {
    for (const name of fs.readdirSync(current)) {
      const full = path.join(current, name), stat = fs.lstatSync(full);
      if (!inside(path.resolve(full))) throw new UpdateError(text('update-outside-folder'));
      if (stat.isSymbolicLink()) {
        if (!inside(path.resolve(path.dirname(full), fs.readlinkSync(full)))) throw new UpdateError(text('update-link-leaves'));
      } else if (stat.isDirectory()) walk(full);
    }
  };
  walk(root);
}

/** The executable inside an unpacked folder: `yt-dlp.exe` on Windows, the executable top-level `yt-dlp*` file on macOS. Looks one folder down when the top is a single folder. */
export function findExecutable(dir: string, platform: Platform): string | undefined {
  const look = (folder: string, prefix: string): string | undefined => {
    for (const name of fs.readdirSync(folder)) {
      const stat = fs.lstatSync(path.join(folder, name));
      if (!stat.isFile()) continue;
      if (platform === 'win' ? name.toLowerCase() === 'yt-dlp.exe' : name.startsWith('yt-dlp')) return prefix + name;
    }
    return undefined;
  };
  const top = look(dir, '');
  if (top) return top;
  const entries = fs.readdirSync(dir);
  if (entries.length === 1 && fs.lstatSync(path.join(dir, entries[0])).isDirectory()) return look(path.join(dir, entries[0]), `${entries[0]}/`);
  return undefined;
}

// ---- The updater ----

export interface UpdaterEngine {
  tool(name: string): string;
  setYtdlpOverride(file: string | undefined): void;
  ytdlpVersion(): Promise<string>;
}
export interface UpdaterOptions {
  engine: UpdaterEngine;
  /** `<userData>`: the updater keeps its files in `<userData>/tools-update`. */
  dataDir: string;
  platform: Platform;
  autoUpdate: () => boolean;
  /** Puts an English updater sentence into the user's language where it leaves (the engine's own `translate`). */
  translate?: (message: string) => string;
  net?: Network;
  unpack?: (zip: string, dir: string) => Promise<void>;
  version?: (exe: string) => Promise<string>;
  /** macOS signing step; skipped on Windows. */
  sign?: (exe: string, tree: string) => Promise<void>;
  firstCheckMs?: number;
  intervalMs?: number;
  now?: () => number;
}
interface Active { version: string; dir: string; exe: string; digest: string; }
export interface CheckResult { installed: boolean; }

export class ToolUpdater extends EventEmitter {
  private root: string;
  private net: Network;
  private unpack: (zip: string, dir: string) => Promise<void>;
  private version: (exe: string) => Promise<string>;
  private sign: (exe: string, tree: string) => Promise<void>;
  private now: () => number;
  private state: EngineStatus = {version: '', bundled: '', updated: false, checking: false};
  private bundledExe = '';
  /** The verified stored override, waiting for warm() to hand it to the engine. */
  private pendingExe?: string;
  private running?: Promise<CheckResult>;
  private lastForced = 0;
  private timers: NodeJS.Timeout[] = [];
  /** Settles when the background version probes after start are finished. */
  warmed: Promise<void> = Promise.resolve();

  constructor(private options: UpdaterOptions) {
    super();
    this.root = path.join(options.dataDir, 'tools-update');
    this.net = options.net ?? createNetwork();
    this.unpack = options.unpack ?? unpackZip(options.platform);
    this.version = options.version ?? readVersion;
    this.sign = options.sign ?? signOnMac;
    this.now = options.now ?? Date.now;
  }

  /** The state as the window sees it: a failure sentence comes out in the user's language (the stored one stays English). */
  status(): EngineStatus {
    const status = {...this.state};
    if (status.error !== undefined && this.options.translate) { try { status.error = this.options.translate(status.error); } catch { /* English stays. */ } }
    return status;
  }
  private update(change: Partial<EngineStatus>) { this.state = {...this.state, ...change}; this.emit('change', this.status()); }
  private activeFile() { return path.join(this.root, 'active.json'); }

  /** Verifies a stored override, hands it to the engine, starts the schedule and warms the tool in the background. */
  async start(): Promise<void> {
    this.bundledExe = this.options.engine.tool('yt-dlp');
    const active = await this.restore();
    if (active) this.update({version: active.version, updated: true});
    const delay = (ms: number, first: boolean) => {
      const timer = setTimeout(() => {
        if (this.options.autoUpdate()) void this.check();
        if (first) this.timers.push(setInterval(() => { if (this.options.autoUpdate()) void this.check(); }, this.options.intervalMs ?? 24 * 3600 * 1000).unref());
      }, ms);
      timer.unref(); this.timers.push(timer);
    };
    delay(this.options.firstCheckMs ?? 60_000, true);
    this.warmed = this.warm(active);
    await Promise.resolve();
  }
  stop() { for (const timer of this.timers) { clearTimeout(timer); clearInterval(timer); } this.timers = []; }

  /** Reads `active.json`; a missing, tampered or unusable override is deleted and the bundled tool stays in use. */
  private async restore(): Promise<Active | undefined> {
    let text: string;
    try { text = fs.readFileSync(this.activeFile(), 'utf8'); } catch { this.cleanOld(undefined); return undefined; }
    try {
      const saved = JSON.parse(text);
      if (!saved || typeof saved.version !== 'string' || typeof saved.dir !== 'string' || typeof saved.exe !== 'string' || typeof saved.digest !== 'string') throw new Error('Bad record');
      const dir = path.resolve(this.root, saved.dir), exe = path.resolve(dir, saved.exe);
      const within = (parent: string, child: string) => { const relative = path.relative(parent, child); return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative); };
      if (!TAG.test(saved.version) || !within(this.root, dir) || !within(dir, exe) || !fs.existsSync(exe)) throw new Error('Bad record');
      if (await treeDigest(dir) !== saved.digest) throw new Error('Changed');
      // Nothing uses an override yet, so folders that are not the current one can go now. The override itself is handed to the engine by
      // warm(), after it knows whether the bundled engine is at least as new: a folder the engine already uses is never deleted.
      this.pendingExe = exe;
      this.cleanOld(saved.dir.split('/')[0]);
      return saved as Active;
    } catch {
      this.dropOverride();
      return undefined;
    }
  }
  private dropOverride() {
    this.options.engine.setYtdlpOverride(undefined);
    try { fs.rmSync(this.root, {recursive: true, force: true}); } catch { /* Retried at the next start. */ }
  }
  private cleanOld(keep: string | undefined) {
    let names: string[];
    try { names = fs.readdirSync(this.root); } catch { return; }
    for (const name of names) if (name !== keep && name !== 'active.json') { try { fs.rmSync(path.join(this.root, name), {recursive: true, force: true}); } catch { /* A running job may still hold it; the next start retries. */ } }
  }
  private storedVersion(): string | undefined {
    try { return JSON.parse(fs.readFileSync(this.activeFile(), 'utf8')).version; } catch { return undefined; }
  }
  private async warm(active: Active | undefined) {
    let bundled = '';
    try { bundled = (await this.version(this.bundledExe)).trim(); } catch { /* The version shows empty. */ }
    if (active && bundled && !isNewerTag(active.version, bundled)) {
      // The app now ships an engine at least as new as the stored one. Drop only the record that was verified, never a newer install.
      // The engine never got this override, so no running job can have files open in it.
      if (this.storedVersion() === active.version) {
        this.dropOverride();
        this.update({version: bundled, bundled, updated: false});
      } else this.update({bundled});
    } else {
      // The stored override is still the newest record: now the engine may use it. A newer install made meanwhile has set its own.
      if (active && this.pendingExe && this.storedVersion() === active.version) this.options.engine.setYtdlpOverride(this.pendingExe);
      this.update({bundled, version: this.state.updated ? this.state.version : bundled});
    }
    try { await this.options.engine.ytdlpVersion(); } catch { /* The warm-up is only for speed. */ }
  }

  /** One check at a time; a second caller gets the running one. `force` is accepted for callers that mean "even with automatic checks off". */
  check(_options: {force?: boolean} = {}): Promise<CheckResult> {
    if (this.running) return this.running;
    this.update({checking: true});
    const done = (change: Partial<EngineStatus>) => { this.running = undefined; this.update({checking: false, ...change}); };
    this.running = this.checkOnce().then(
      result => { done({lastCheck: new Date(this.now()).toISOString(), error: undefined}); return result; },
      error => { done({lastCheck: new Date(this.now()).toISOString(), error: error instanceof UpdateError ? error.message : text('update-check-failed')}); return {installed: false}; }
    );
    return this.running;
  }

  private async checkOnce(): Promise<CheckResult> {
    await this.warmed; // Take turns with the start-up warm-up, which may drop the override.
    const tag = tagFromLocation(await this.net.latestLocation());
    if (!tag) throw new UpdateError(text('update-no-version'));
    let current = this.state.version;
    if (!current) { try { current = (await this.options.engine.ytdlpVersion()).trim(); } catch { current = ''; } }
    if (!isNewerTag(tag, current)) return {installed: false};
    await this.install(tag);
    return {installed: true};
  }

  private async install(tag: string) {
    const {platform, engine} = this.options;
    const asset = assetName(platform);
    const base = `${RELEASES}/download/${tag}`;
    const expected = sumFor(await this.net.text(`${base}/SHA2-256SUMS`, MAX_SUMS_BYTES), asset);
    if (!expected) throw new UpdateError(text('update-no-checksum'));
    const folder = path.join(this.root, tag), dir = path.join(folder, 'yt-dlp'), zip = path.join(folder, asset);
    const rootBefore = fs.existsSync(this.root) ? fs.readdirSync(this.root) : [];
    fs.rmSync(folder, {recursive: true, force: true});
    fs.mkdirSync(folder, {recursive: true});
    let activated = false;
    try {
      await this.net.download(`${base}/${asset}`, zip, MAX_ZIP_BYTES);
      if (await sha256File(zip) !== expected) throw new UpdateError(text('update-bad-checksum'));
      await this.unpack(zip, dir);
      fs.rmSync(zip, {force: true});
      const extra = fs.readdirSync(folder).filter(name => name !== 'yt-dlp');
      const rootAfter = fs.readdirSync(this.root).filter(name => !rootBefore.includes(name) && name !== tag);
      if (extra.length || rootAfter.length) throw new UpdateError(text('update-outside-folder'));
      assertContained(dir);
      const exeRelative = findExecutable(dir, platform);
      if (!exeRelative) throw new UpdateError(text('update-no-program'));
      const exe = path.join(dir, exeRelative);
      if (platform === 'mac') { try { await this.sign(exe, dir); } catch { throw new UpdateError(SECURITY_BLOCKED); } }
      let printed: string;
      try { printed = (await this.version(exe)).trim(); } catch { throw new UpdateError(SECURITY_BLOCKED); }
      if (printed !== tag) throw new UpdateError(text('update-wrong-version'));
      const record: Active = {version: tag, dir: `${tag}/yt-dlp`, exe: exeRelative, digest: await treeDigest(dir)};
      const temp = `${this.activeFile()}.${process.pid}.tmp`;
      fs.writeFileSync(temp, JSON.stringify(record));
      fs.renameSync(temp, this.activeFile());
      activated = true;
      engine.setYtdlpOverride(exe);
      this.update({version: tag, updated: true});
      // The previous override folder may still be in use by a running download: it is deleted at the next start (restore), never now.
    } finally {
      if (!activated) fs.rmSync(folder, {recursive: true, force: true});
    }
  }

  /** The engine's `outdated` hook: one forced check, at most once per 10 minutes; true only when a newer engine was installed. */
  outdated = async (_jobId?: string): Promise<boolean> => {
    // This check is automatic: with "update automatically" off, nothing is downloaded or installed.
    if (!this.options.autoUpdate()) return false;
    if (this.running) return (await this.running).installed;
    if (this.now() - this.lastForced < OUTDATED_COOLDOWN && this.lastForced) return false;
    this.lastForced = this.now();
    return (await this.check({force: true})).installed;
  };
}
