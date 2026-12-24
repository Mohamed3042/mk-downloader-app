import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import dns from 'node:dns';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { pipeline } from 'node:stream/promises';
import { applyMeta, classifyError, CodedError, downloadArgs, drmFailure, needsFrameCount, refusedWith403, errorDetail, friendlyError, hasKnownCodec, headerArgs, infoArgs, isOutdatedError, isPrivateTarget, namesRobotCheck, needsImpersonation, normalizeMedia, pickEntries, probeVerdict, qualityArgs, resizeFilter, safeInfo, safeName, safeThumbnail, validateUrl, vimeoTarget, ytdlpRefusesExt } from './media';
import { sha256File, treeDigest } from './tree-digest';
import type { Format, Job, Media, Snapshot } from '../src/types';
import { cleanCookies, cleanPasses, cookieLease, scopedCookieHeader, type AuthLease } from './accounts';
import { atAddress, byAddress, close, dropTwins, fitsPlayer, isPlayed, isStitched, keptInfo, tellingPart, orderItems, pairUp, pieceShape, readPlayers, readStreams, roundedLengths, sameAddress, speaksFor, splitPieces, standInFor, withoutChildren, wordsLink, type FoundItem, type PageList, type PageStream, type Piece } from './page-lists';
import { isRelayed, sessionRelay, type Pass, type SessionRelay } from './session-relay';
import { localize, text } from './engine-text';
import { idRebuiltEmbed, probeReferer, refererFor, sameSite, toolTargetVerdict, type LookupAll } from './sniff-rules';

const running = new Set(['queued', 'downloading', 'waiting', 'converting', 'reconnecting']);
const interruptedText = text('job-interrupted');
const interruptedRecording = text('job-interrupted-recording');
export interface EngineOptions {
  tools: string; data: string; downloads: string; retryDelayMs?: number; auth?: () => Promise<AuthLease>; spawn?: typeof spawn;
  /** Starts Windows taskkill (default: the real one). A stand-in for tests. */
  taskkill?: typeof spawn;
  /** No progress from ffmpeg for this long fails the convert (default 120 s). */
  convertStallMs?: number;
  /** No progress from a yt-dlp download for this long fails it (default 5 min). */
  downloadStallMs?: number;
  /** close() gives up waiting for children after this long (default 20 s). */
  closeTimeoutMs?: number;
  /** A tool still running this long after Stop, Pause or Cancel is ended directly (default 10 s). */
  killWaitMs?: number;
  /** Asked once per job or inspect when a failure looks like an outdated engine. True means a newer engine is now installed: retry once. */
  outdated?: (jobId: string) => Promise<boolean>;
  /** Lets inspect reach this PC and the LAN. For local fixtures only. */
  allowPrivateTargets?: boolean;
  /** The language of what leaves the engine (snapshots, events, thrown errors). Stored state stays English. Default English. */
  lang?: () => 'en' | 'ar';
  /** Resolves a host name to all its addresses before a tool reads an address the page reader found. Tests pass a stub. */
  lookup?: LookupAll;
}
/** How a check runs: `signal` ends it (its tools are killed, its slot freed); `reader` marks streams the in-app page reader found. */
export interface CheckOptions { signal?: AbortSignal; reader?: boolean; }
const defaultLookup: LookupAll = host => dns.promises.lookup(host, { all: true, verbatim: true });
/** Waits for `promise` unless `signal` aborts first: then throws 'Cancelled' at once (the promise runs on, unheard). */
async function untilAborted<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) throw new Error('Cancelled');
  let onAbort: (() => void) | undefined;
  try { return await Promise.race([promise, new Promise<never>((_, reject) => { onAbort = () => reject(new Error('Cancelled')); signal.addEventListener('abort', onAbort, { once: true }); })]); }
  finally { if (onAbort) signal.removeEventListener('abort', onAbort); }
}
/** No saved sign-in: for a found stream on another site than the page the person asked for. */
const noLease = (): AuthLease => ({ args: [], dispose: () => {} });
interface Stall { ms: number; message: string; progress: (line: string) => boolean; /** True on the line after which silence is expected (ffmpeg's `progress=end`, then the faststart rewrite): the watchdog stops for good. */ end?: (line: string) => boolean; }
/** What ffmpeg and ffprobe may open when they read a file this app already saved: no network, no playlists that point elsewhere. */
const LOCAL_PROTOCOLS = 'file,crypto,data';
const REMOTE_PROTOCOLS = 'http,https,tcp,tls,crypto,data';
const HISTORY_LIMIT = 500;
const INSPECTED_LIMIT = 200;
const toolHashFile = 'tool-hashes.json';

/** Moves a finished file into its final name without ever overwriting: hard link and unlink, else rename, else copy. Keeps " (1)" naming. Async, so a slow disk or a macOS permission prompt never freezes the app. */
export async function placeFile(source: string, directory: string, stem: string, ext: string): Promise<string> {
  const files = fs.promises;
  const exists = (file: string) => files.lstat(file).then(() => true, () => false);
  for (let number = 0; ; number++) {
    const destination = path.join(directory, `${stem}${number ? ` (${number})` : ''}.${ext}`);
    try { await files.link(source, destination); try { await files.unlink(source); } catch { /* The work folder removal takes it. */ } return destination; }
    catch (error: any) { if (error.code === 'EEXIST') continue; }
    // No hard links here (exFAT, some network drives): rename, but only onto a name that is free.
    if (await exists(destination)) continue;
    try { await files.rename(source, destination); return destination; } catch { /* Fall through to a copy. */ }
    try { await files.copyFile(source, destination, fs.constants.COPYFILE_EXCL); return destination; }
    catch (error: any) { if (error.code !== 'EEXIST') throw error; }
  }
}
export interface RequestContext { referer?: string; userAgent?: string; cookies?: string; /** The headers the page added to its own requests, each with its address. */ sent?: Pass[]; origin?: string; /** The read needed browser impersonation, so the download does too. Never comes from a caller. */ impersonate?: boolean; }
export interface DirectRequest extends Omit<RequestContext, 'sent'> { sent?: unknown; /** Names an item of an earlier page check. */ ref?: unknown; url: unknown; pageUrl?: unknown; title?: unknown; thumbnail?: unknown; format: unknown; quality: unknown; live?: unknown; playlistIndex?: unknown; }
/** A stream the page reader saw: kind 'page' is an embed page (youtube.com/embed/..., player.vimeo.com/video/...), read with its named extractor and the page as referer. */
export interface PageRequest { pageUrl: unknown; streams?: unknown; userAgent?: unknown; cookies?: unknown; /** true: return media from up to 5 successful streams instead of only the first. */ all?: unknown; /** The page's players, the watched one first. With `all` it asks for the tab check (inspectTab). */ players?: unknown; pageTitle?: unknown; }
/** What a tab check remembers of one item: enough to save it without asking the page's address again. Memory only. */
interface KeptItem { info?: any; /** The same for the same film however often its page is checked. */ film?: string; /** Its list joins several pieces (adverts put into the film). */ pieces?: boolean; /** The words of such a list, when it is a DASH one. */ words?: string; /** Its list says how long the parts are in round numbers only. */ rounded?: boolean; /** No address stands for it: a list only the page had, or a picture and a sound apart. */ only: boolean; /** Its address is a stream's, not a page's. */ stream?: boolean; /** Its address is an HLS list. */ hls?: boolean; origin?: string; /** What the server was told of the page when it was checked; '' is nothing. */ referer?: string; impersonate?: boolean; duration?: number; }
interface TabRead { raw: any; media: Media[]; stream: PageStream; impersonate: boolean; words: boolean; }
/** What a checked item remembers for its download: the request it was read with. Memory only. */
interface Inspected { media: Media; context?: RequestContext; impersonate?: boolean; /** The address came from a page or the page reader, not from the person. */ streamed?: boolean; /** The in-app page reader found it: its address is checked again before every tool run. */ reader?: boolean; /** Found on another site than the page: never runs with the saved sign-in. */ noAuth?: boolean; }
/** What a read needs besides its request: the check's cancel signal, and whether its addresses came from the page reader. */
interface ReadOptions { signal?: AbortSignal; reader?: boolean; /** Gets the tool's whole answer. */ onRaw?: (raw: any) => void; /** What to probe in place of an address that only this app knows. */ probeAt?: (url: string) => string | undefined; /** Carries the page's session for this read. */ relay?: SessionRelay; }
interface ReadResult { media: Media[]; impersonate: boolean; }
/** A proxy that is set for the tools must not get the requests to this PC itself: it could not answer them, and would see the page's session. */
function toolEnvironment(): { env?: NodeJS.ProcessEnv } {
  const { env } = process;
  if (!['http_proxy', 'HTTP_PROXY', 'https_proxy', 'HTTPS_PROXY', 'all_proxy', 'ALL_PROXY'].some(name => env[name])) return {};
  const set = env.no_proxy || env.NO_PROXY;
  // Everything goes directly already; written beside another name the star would count for nothing.
  if (set?.trim() === '*') return {};
  const direct = [set, '127.0.0.1'].filter(Boolean).join(',');
  return { env: { ...env, no_proxy: direct, NO_PROXY: direct } };
}
/** The info of a download with every address the page's session belongs to put through the relay. */
function throughRelay(info: any, relay: SessionRelay): any {
  return { ...info, formats: info.formats.map((format: any) => ({
    ...format, url: relay.at(format.url), ...(format.hls_media_playlist_data ? { hls_media_playlist_data: relay.words(format.hls_media_playlist_data) } : {}),
    ...(Array.isArray(format.fragments) ? { fragments: format.fragments.map((fragment: any) => ({ ...fragment, url: relay.at(fragment.url) })) } : {})
  })) };
}
/** A film cut into more pieces than this is left to the ordinary way. */
const MAX_PIECES = 400, MAX_PERIODS = 60;
/** The least that must be there of a film said to be so long. Round numbers of a packager can be nearly twice too large. */
const leastOf = (seconds: number, roughly: boolean) => seconds * (roughly ? 0.5 : 0.9) - 2;
/** How a film is cut: of how many files each piece is, how long it is, and whether that is only a round number. */
interface Cut { info?: any; files: number[]; seconds: number[]; rounded: boolean[]; }
const PROBE_LIMIT = 6, PROBE_PARALLEL = 3, STREAM_LIMIT = 5, STREAM_PARALLEL = 2;
/** A tab check: how many streams it reads, how long it goes on once it has something to offer, and how many items it remembers. */
const TAB_READS = 12, TAB_MORE_MS = 20_000, KEPT_LIMIT = 60;
/** How long a check waits for the words of a list that it asks for itself. */
const LIST_WAIT_MS = 8000;
/** The extension gives a check up after three minutes; nothing goes on for a panel that is not waiting any more. */
const TAB_LIMIT_MS = 165_000;
/** yt-dlp's refusal of a name off its extension list (its CVE-2024-38519 guard). The extension can be of any length. */
const ODD_REFUSAL = /extracted extension \(.*?\) is unusual and will be skipped/i;
/** What yt-dlp adds to a name while it works: .part, .ytdl, and a fragment's -FragN (then .part again). */
const WORK_SUFFIX = /(?:\.part|\.ytdl|-Frag\d+)$/i;
const PROBE_KEEPS_RAW = /timed out|Server returned|HTTP error|Connection (?:refused|reset|timed)|ECONN|getaddrinfo|Network is unreachable|Temporary failure|Name or service|ENOTFOUND|spawn\b|EPERM|EACCES|ENOENT/i;
/** Reads as "no video here" (classifyError). Never shown: the plain sentence for it is. */
const NOT_IT = 'ERROR: Unsupported URL';
/** 401 or 403: the server wants to know who asks. */
const refusedToUs = (error: unknown) => /\bHTTP Error 40[13]\b/.test(String(error));
/** Runs fn over items, at most `limit` at once, results in input order. */
async function pool<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => { while (next < items.length) { const index = next++; results[index] = await fn(items[index], index); } }));
  return results;
}
const headerValue = (value: unknown) => {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || value.length > 8192 || /[\r\n\0]/.test(value)) throw new Error(text('header-refused'));
  return value;
};
export class Engine extends EventEmitter {
  jobs: Job[] = [];
  directory: string;
  startupError?: string;
  private children = new Map<string, ChildProcess>();
  private active = new Map<string, Promise<void>>();
  private inspected = new Map<string, Inspected>();
  private kept = new Map<string, KeptItem>();
  /** The saved pieces of a stitched film, between its download and its conversion. */
  private toJoin = new Map<string, { files: string[]; least: number[] }>();
  private converting = false;
  private closing = false;
  private retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private inspectCount = 0;
  private inflight = new Set<Promise<unknown>>();
  private inspectWaiters: (() => void)[] = [];
  // Referer, user agent and cookies for browser jobs. Memory only: never on a Job, so never in state.json.
  private contexts = new Map<string, RequestContext>();
  private stopping = new Set<string>();
  /** Jobs whose final file is being saved: past the commit point, so Pause and Cancel are refused. */
  private saving = new Set<string>();
  private lastEmit = 0;
  private emitTimer?: ReturnType<typeof setTimeout>;
  // A start-up message that goes away by itself after the next good save (unlike a tool failure).
  private transientError?: string;
  private toolsError?: string;
  private ytdlpOverride?: string;
  private manifestTrees?: Record<string, {exe: string; digest: string}>;
  private outdatedAsked = new Set<string>();
  /** What the updater said per id: false means it has no newer engine, so no message may promise one. */
  private updaterSaid = new Map<string, boolean>();
  constructor(private options: EngineOptions) {
    super();
    this.directory = options.downloads;
    fs.mkdirSync(options.data, { recursive: true });
    // A list that a crash left behind.
    for (const name of fs.readdirSync(options.data)) if (/^list-[a-f0-9-]{36}\.json$/.test(name)) { try { fs.rmSync(path.join(options.data, name), { force: true }); } catch { /* Swept on a later start. */ } }
    const state = path.join(options.data, 'state.json');
    if (fs.existsSync(state)) {
      try {
        const saved = JSON.parse(fs.readFileSync(state, 'utf8'));
        if (typeof saved.directory === 'string' && path.isAbsolute(saved.directory)) this.directory = saved.directory;
        if (!Array.isArray(saved.jobs)) throw new Error('Invalid history');
        // A job that never started waits for the tool check and runs; one that had started can be resumed.
        // A "could not be stopped" report is about the last run's tool: after a restart it is no longer true.
        this.jobs = saved.jobs.filter((j: Job) => j && typeof j.jobId === 'string' && typeof j.title === 'string').map((j: Job) => j.code === 'stop-failed' ? {...j, code: undefined, error: undefined} : j).map((j: Job) => running.has(j.status) && !(j.status === 'queued' && !j.resumable) ? {...j, status: 'interrupted', error: j.live ? interruptedRecording : interruptedText} : j);
        // 2.1 had no cap and the next save rewrites the file: keep the old file once, so nothing is lost for good.
        const before = this.jobs.length;
        this.trimHistory();
        if (this.jobs.length < before) { try { fs.copyFileSync(state, `${state}.backup-${Date.now()}`); } catch { /* The trim still applies; the cap is a rule of 3.0. */ } }
      } catch {
        this.startupError = this.transientError = text('startup-history-unreadable');
        const backup = `${state}.backup-${Date.now()}`;
        try { fs.copyFileSync(state, backup); } catch { try { fs.renameSync(state, backup); } catch { /* Start with an empty history; the next save replaces the file. */ } }
      }
    }
  }
  snapshot(): Snapshot { return { jobs: this.jobViews(), directory: this.directory, startupError: this.startupError === undefined ? undefined : this.translate(this.startupError) }; }
  /** An engine sentence in the user's language right now; anything else comes back as it was. */
  translate(message: string): string { return localize(message, this.language()); }
  private language(): 'en' | 'ar' { try { return this.options.lang?.() === 'ar' ? 'ar' : 'en'; } catch { return 'en'; } }
  /** A job as the window may see it: the stored job itself, or a copy whose error is in the user's language. */
  private view(job: Job): Job {
    if (!job.error) return job;
    const error = this.translate(job.error);
    return error === job.error ? job : {...job, error};
  }
  /** Every job as the window may see it (the stored list itself while nothing needs translating). */
  jobViews(): Job[] {
    const views = this.jobs.map(job => this.view(job));
    return views.every((job, index) => job === this.jobs[index]) ? this.jobs : views;
  }
  jobView(id: string): Job | undefined { const job = this.jobs.find(j => j.jobId === id); return job && this.view(job); }
  /** Call after the language changed: an open window gets the jobs again in the new language. */
  refreshLanguage(): void { this.lastEmit = Date.now(); this.emit('change', this.snapshot()); }
  /** Puts the message of an error thrown to a caller into the user's language; code and detail stay as they are. */
  private localized<E>(error: E): E {
    if (error instanceof Error) { const message = this.translate(error.message); if (message !== error.message) error.message = message; }
    return error;
  }
  private guard<T>(run: () => T): T {
    try {
      const result = run();
      return result instanceof Promise ? result.catch(error => { throw this.localized(error); }) as T : result;
    } catch (error) { throw this.localized(error); }
  }
  /** Keeps at most HISTORY_LIMIT rows: the oldest finished rows go first, a row that is active or can be resumed never does. */
  private trimHistory() {
    let excess = this.jobs.length - HISTORY_LIMIT;
    for (let i = this.jobs.length - 1; i >= 0 && excess > 0; i--) {
      const job = this.jobs[i];
      if (['done', 'cancelled', 'error'].includes(job.status) && !job.resumable) { this.jobs.splice(i, 1); excess--; }
    }
  }
  /** On every enqueue: the history cap, and the checked-link memory loses its oldest entries. */
  private prune() {
    this.trimHistory();
    for (const key of this.inspected.keys()) { if (this.inspected.size <= INSPECTED_LIMIT) break; this.inspected.delete(key); }
  }
  private changed(persist = true) {
    if (persist) {
      try {
        const filename = path.join(this.options.data, 'state.json');
        fs.writeFileSync(`${filename}.tmp`, JSON.stringify({jobs: this.jobs, directory: this.directory}));
        fs.renameSync(`${filename}.tmp`, filename);
        if (this.transientError && this.startupError === this.transientError) this.startupError = undefined;
        this.transientError = undefined;
      } catch { if (!this.startupError || this.startupError === this.transientError) this.startupError = this.transientError = text('startup-history-unsaved'); }
    }
    const send = () => { this.lastEmit = Date.now(); this.emit('change', this.snapshot()); };
    if (persist || Date.now() - this.lastEmit > 200) send();
    else if (!this.emitTimer) this.emitTimer = setTimeout(() => { this.emitTimer = undefined; send(); }, 200);
  }
  /** The updater's newer yt-dlp, or undefined to use the bundled one. */
  setYtdlpOverride(file: string | undefined): void { this.ytdlpOverride = file; }
  tool(name: string) {
    if (name === 'yt-dlp' && this.ytdlpOverride) return this.ytdlpOverride;
    return this.bundledTool(name);
  }
  /** yt-dlp may ship as a folder: the manifest's `trees` entry then names the executable inside <tools>/yt-dlp/. */
  private trees(): Record<string, {exe: string; digest: string}> {
    if (!this.manifestTrees) {
      this.manifestTrees = {};
      try {
        const trees = JSON.parse(fs.readFileSync(path.join(this.options.tools, 'manifest.json'), 'utf8')).trees;
        for (const [name, tree] of Object.entries<any>(trees || {})) if (typeof tree?.exe === 'string' && tree.exe && path.basename(tree.exe) === tree.exe && typeof tree.digest === 'string') this.manifestTrees[name] = {exe: tree.exe, digest: tree.digest};
      } catch { /* No manifest or no trees: the single-file layout. */ }
    }
    return this.manifestTrees;
  }
  private bundledTool(name: string) {
    const tree = this.trees()[name];
    if (tree) return path.join(this.options.tools, name, tree.exe);
    return path.join(this.options.tools, name + (process.platform === 'win32' ? '.exe' : ''));
  }
  /** Runs `--version` on the yt-dlp in use. */
  async ytdlpVersion(): Promise<string> {
    return (await this.execute(`version-${randomUUID()}`, 'yt-dlp', ['--ignore-config', '--version'], undefined, 15000, {args: [], dispose: () => {}})).trim();
  }
  verifyTools(): Promise<void> { return this.guard(() => this.verifyToolsRun()); }
  private async verifyToolsRun() {
    this.manifestTrees = undefined;
    let manifest: any;
    try { manifest = JSON.parse(fs.readFileSync(path.join(this.options.tools, 'manifest.json'), 'utf8')); }
    catch { throw new Error(text('tools-manifest-missing')); }
    // Size + mtime cache: a file that is unchanged since it last hashed good is not read again.
    const cacheFile = path.join(this.options.data, toolHashFile);
    let cache: Record<string, {size: number; mtimeMs: number; sha256: string}> = {};
    try { const saved = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); if (saved && typeof saved === 'object') cache = saved; } catch { /* No cache yet. */ }
    const good: typeof cache = {};
    const pending: typeof cache = {};
    const hashOf = async (file: string, stat: fs.Stats) => {
      const known = cache[file];
      if (known && known.size === stat.size && known.mtimeMs === stat.mtimeMs && typeof known.sha256 === 'string') { pending[file] = known; return known.sha256; }
      // Streamed: reading these whole would push hundreds of MB through an app that idles in the tray.
      const sha256 = await sha256File(file);
      pending[file] = {size: stat.size, mtimeMs: stat.mtimeMs, sha256};
      return sha256;
    };
    const missing = (name: string) => new Error(text('tools-missing', {name}));
    const broken = (name: string) => new Error(text('tools-broken', {name}));
    try {
      for (const name of ['yt-dlp', 'ffmpeg', 'ffprobe', 'deno']) {
        const tree = this.trees()[name];
        if (tree) {
          const dir = path.join(this.options.tools, name);
          if (!fs.existsSync(path.join(dir, tree.exe))) throw missing(name);
          let digest: string;
          try { digest = await treeDigest(dir, hashOf); } catch { throw missing(name); }
          if (digest !== tree.digest) throw broken(name);
        } else {
          const file = this.bundledTool(name);
          let stat: fs.Stats;
          try { stat = fs.statSync(file); } catch { throw missing(name); }
          let hash: string;
          try { hash = await hashOf(file, stat); } catch { throw missing(name); }
          if (manifest.files?.[path.basename(file)] !== hash) throw broken(name);
        }
        Object.assign(good, pending);
        for (const key of Object.keys(pending)) delete pending[key];
      }
    } finally {
      // Only hashes that belong to a tool that passed are remembered.
      try { fs.writeFileSync(cacheFile, JSON.stringify(good)); } catch { /* A cache that cannot be written is only slower. */ }
    }
    this.pump();
  }
  /** Runs the tool check again ("Check again"): sets or clears the start-up error, naming the cause. */
  async recheckTools(): Promise<void> {
    try {
      await this.verifyToolsRun();
      if (this.toolsError && this.startupError === this.toolsError) this.startupError = undefined;
      this.toolsError = undefined;
    } catch (error) {
      this.toolsError = this.startupError = String((error as Error)?.message ?? error).replace(/^(?:Error: )+/, '');
    }
    this.changed(false);
  }
  private baseArgs() {
    return ['--ignore-config', '--no-plugin-dirs', '--no-playlist', '--no-warnings', '--no-colors', '--socket-timeout', '25', '--retries', '2', '--fragment-retries', '2', '--js-runtimes', `deno:${this.tool('deno')}`, '--ffmpeg-location', this.options.tools];
  }
  private async execute(id: string, binary: string, args: string[], onLine?: (line: string) => void, timeout = 0, authLease?: AuthLease, stall?: Stall): Promise<string> {
    const job = this.jobs.find(j => j.jobId === id);
    // A job for an address the page reader found: checked again before each yt-dlp run (its address can resolve differently now),
    // and one found on another site than the page never gets the saved sign-in.
    if (job && binary === 'yt-dlp' && (job as any).readerFound) await this.refuseReaderTarget(job.url, 'private-not-downloaded');
    const lease = authLease || (binary === 'yt-dlp' && this.options.auth && !(job as any)?.noAuth ? await this.options.auth() : undefined);
    if (lease) args = [...lease.args, ...args];
    // An address that carries the page's session goes to the tool in a file: anybody on this PC can read a command line.
    const last = args.lastIndexOf('--'), secret = binary === 'yt-dlp' && last >= 0 && isRelayed(args[last + 1]) ? path.join(this.options.data, `list-${randomUUID()}.json`) : undefined;
    if (secret) { fs.mkdirSync(this.options.data, { recursive: true }); fs.writeFileSync(secret, `${args[last + 1]}\n`, { mode: 0o600 }); args = [...args.slice(0, last), '--batch-file', secret, ...args.slice(last + 2)]; }
    // A recording that is closing still gets its convert step; nothing else may start.
    const closed = this.closing && !(job?.live && binary !== 'yt-dlp');
    if (closed || (job && ['paused','cancelled'].includes(job.status)) || (binary === 'yt-dlp' && this.stopping.has(id))) { if (!authLease) lease?.dispose(); if (secret) fs.rmSync(secret, { force: true }); throw new Error('Cancelled'); }
    try { return await new Promise<string>((resolve, reject) => {
      const child = (this.options.spawn ?? spawn)(this.tool(binary), args, { windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32', ...toolEnvironment() });
      this.children.set(id, child);
      let output = '', errors = '', expired = false, stalled = false;
      const timer = timeout ? setTimeout(() => { expired = true; this.kill(id); }, timeout) : undefined;
      // The stall watchdog restarts on every line that shows progress; silence for stall.ms ends the run.
      let stallTimer: ReturnType<typeof setTimeout> | undefined;
      let finished = false;
      const arm = () => { if (!stall || finished) return; clearTimeout(stallTimer); stallTimer = setTimeout(() => { stalled = true; this.kill(id); }, stall.ms); stallTimer.unref?.(); };
      arm();
      // Line readers keep nothing: a recording can print for days.
      if (!onLine) child.stdout!.on('data', chunk => { output += chunk.toString(); if (output.length > 32_000_000) { errors = text('job-metadata-too-large'); this.kill(id); } });
      child.stderr!.on('data', chunk => { errors = (errors + chunk.toString()).slice(-12000); });
      if (onLine) createInterface({ input: child.stdout! }).on('line', line => { if (stall?.end?.(line)) { finished = true; clearTimeout(stallTimer); } else if (stall?.progress(line)) arm(); onLine(line); });
      child.on('error', error => { if (timer) clearTimeout(timer); clearTimeout(stallTimer); this.children.delete(id); reject(error); });
      child.on('close', code => {
        if (timer) clearTimeout(timer);
        clearTimeout(stallTimer);
        this.children.delete(id);
        if (code === 0 && !expired && !stalled) resolve(output);
        else reject(Object.assign(new Error(stalled ? stall!.message : expired ? text('job-timed-out') : errors || `${binary} exited with code ${code}`), { exit: code }));
      });
    }); } finally { if (!authLease) lease?.dispose(); if (secret) fs.rmSync(secret, { force: true }); }
  }
  /**
   * Ends a job's tool. Resolves once the tool's 'close' arrives. One still running after `waitMs` (a recording's Stop keeps this full wait
   * to finish its file) is ended directly; one that survives even that is reported on its job.
   * 'close', not the tool's own exit, is the test: it comes only when every process holding the tool's pipes is gone. On Windows a killed
   * yt-dlp.exe can leave its ffmpeg running with them (a live recording), and the job would hang with nothing said.
   * A tool that has exited is never ended by PID (taskkill): Node no longer holds its process, so Windows may have given that PID to
   * another program, which taskkill /t /f would end with its whole tree. Its leftover ffmpeg is then reported, not ended.
   */
  private kill(id: string, waitMs = this.options.killWaitMs ?? 10000): Promise<void> {
    const child = this.children.get(id);
    // A child is in `children` until its 'close'.
    if (!child) return Promise.resolve();
    const exited = () => child.exitCode !== null || child.signalCode !== null;
    const spawnKill = this.options.taskkill ?? spawn;
    /** Windows taskkill of the whole tree from the tool's PID; `settled` gets its exit code, or null when it could not start. */
    const taskkill = (settled: (code: number | null, why?: string) => void) => {
      try {
        spawnKill('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' })
          .on('error', error => settled(null, error.message))
          .on('exit', code => settled(code));
      } catch (error) { settled(null, String(error)); }
    };
    let closed = false;
    const gone = new Promise<void>(resolve => {
      let last: ReturnType<typeof setTimeout> | undefined, direct: ReturnType<typeof setTimeout> | undefined;
      const timer = setTimeout(() => {
        if (closed) { resolve(); return; }
        console.warn(`[engine] ${id}: the tool (pid ${child.pid}) has not closed ${waitMs} ms after the kill; ending it directly.`);
        let killed = false;
        const sigkill = () => { if (killed || closed) return; killed = true; try { child.kill('SIGKILL'); } catch { /* Checked below. */ } };
        const step = Math.min(waitMs, 2000);
        // The tree first: taskkill /t walks it from the tool's PID, so the tool itself is ended only once taskkill is done (or half the
        // last wait has passed with no answer from it).
        if (process.platform === 'win32' && child.pid) { if (!exited()) { taskkill(() => sigkill()); direct = setTimeout(sigkill, step / 2); direct.unref?.(); } }
        else sigkill();
        last = setTimeout(() => {
          if (!closed) {
            console.error(`[engine] ${id}: the tool (pid ${child.pid}) could not be stopped.`);
            const job = this.jobs.find(j => j.jobId === id);
            if (job) { job.error = text('job-stop-failed'); job.code = 'stop-failed'; this.changed(); }
          }
          resolve();
        }, step);
        last.unref?.();
      }, waitMs);
      timer.unref?.();
      child.once('close', () => {
        closed = true; clearTimeout(timer); clearTimeout(last); clearTimeout(direct);
        // The tool closed after all: the report is no longer true.
        const job = this.jobs.find(j => j.jobId === id);
        if (job?.code === 'stop-failed') { job.code = undefined; job.error = undefined; this.changed(); }
        resolve();
      });
    });
    if (!child.pid) { child.kill(); return gone; }
    if (process.platform === 'win32') {
      // taskkill can fail (access denied, a busy system): then the tool itself is ended, and that is logged.
      let fellBack = false;
      const fallback = (why: string) => {
        if (fellBack || exited()) return;
        fellBack = true;
        console.warn(`[engine] ${id}: taskkill ${why}; ending the tool (pid ${child.pid}) directly.`);
        try { child.kill(); } catch { /* The wait below logs a tool that stays. */ }
      };
      if (!exited()) taskkill((code, why) => { if (code === null) fallback(`could not start (${why})`); else if (code !== 0) fallback(`exited with code ${code}`); });
    }
    else { try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } }
    return gone;
  }
  /** One yt-dlp metadata read; when a site refuses it (HTTP 403 or 406) without naming a robot check, it is read once more the way a browser asks. Throws the raw failure so callers can classify it. */
  private async read(url: string, extra: string[], lease?: AuthLease, context?: RequestContext, options: ReadOptions = {}): Promise<ReadResult> {
    try { return { media: await this.readOnce(url, extra, lease, context, options), impersonate: false }; }
    catch (error) {
      if (this.closing || options.signal?.aborted || (error as any)?.fromProbe || !needsImpersonation(String(error))) throw error;
      try { return { media: await this.readOnce(url, [...extra, '--impersonate', 'chrome'], lease, context, options), impersonate: true }; }
      catch (second) {
        // A tool that cannot impersonate at all must not hide the first, real answer.
        if (/impersonat/i.test(String(second)) && !needsImpersonation(String(second))) throw error;
        throw Object.assign(second instanceof Error ? second : new Error(String(second)), { impersonated: true });
      }
    }
  }
  /** One tool run of a check. An abort of the check's signal kills the run's process tree; one not yet started never starts. */
  private async checkTool(binary: string, args: string[], timeout: number, lease: AuthLease | undefined, signal: AbortSignal | undefined): Promise<string> {
    if (signal?.aborted) throw new Error('Cancelled');
    const id = `inspect-${randomUUID()}`;
    if (!signal) return this.execute(id, binary, args, undefined, timeout, lease);
    // stopping: a yt-dlp run still waiting for its sign-in lease sees it and never spawns; kill: one already running ends.
    const onAbort = () => { this.stopping.add(id); this.kill(id); };
    signal.addEventListener('abort', onAbort, { once: true });
    try { return await this.execute(id, binary, args, undefined, timeout, lease); }
    finally { signal.removeEventListener('abort', onAbort); this.stopping.delete(id); }
  }
  /** Refuses an address the page reader found unless it is http(s) on a host whose every address is public. yt-dlp and ffprobe
   *  then resolve the name again, follow redirects and open HLS/DASH segment hosts on their own: neither the second lookup, nor a
   *  redirect, nor a segment's host is checked (a known gap; a local egress proxy would close it). */
  private async refuseReaderTarget(url: string, key: 'private-not-checked' | 'private-not-downloaded', signal?: AbortSignal) {
    if (this.options.allowPrivateTargets) return;
    const verdict = await untilAborted(toolTargetVerdict(url, this.options.lookup ?? defaultLookup), signal);
    if (verdict === 'refused') throw new CodedError('failed', text(key));
    if (verdict === 'unknown') { let host = ''; try { host = new URL(url).hostname; } catch { /* refused above */ } throw new Error(`getaddrinfo EAI_AGAIN ${host}`); }
  }
  private async readOnce(url: string, extra: string[], lease?: AuthLease, context?: RequestContext, options: ReadOptions = {}): Promise<Media[]> {
    // A stream the page reader found is checked before every yt-dlp launch: the first, the browser-like retry and the one after an engine update.
    if (options.reader) await this.refuseReaderTarget(url, 'private-not-checked', options.signal);
    const { relay } = options;
    try {
      const output = await this.checkTool('yt-dlp', [...this.baseArgs(), ...extra, '--skip-download', '--dump-single-json', '--', relay?.at(url) ?? url], 90000, lease, options.signal);
      return await this.finishRead(JSON.parse(relay?.real(output) ?? output), url, lease, context, options);
    } catch (error) { if (relay && error instanceof Error) error.message = relay.real(error.message); throw error; }
  }
  /** The second half of a read: names the codecs the tool did not know, then turns its answer into media. */
  private async finishRead(raw: any, url: string, lease?: AuthLease, context?: RequestContext, options: ReadOptions = {}): Promise<Media[]> {
    // The playlist question is decided first, so nothing is probed for a link that is refused anyway.
    const picks = pickEntries(raw, url);
    // Generic direct-media links often have no codec metadata from the extractor: probe those streams instead of inventing
    // audio/video availability. Only the kept entries, six at most, three at a time; the rest stay unknown.
    const needy = picks.filter(({ entry }) => !hasKnownCodec(entry.formats || [entry]) && (entry.formats || [entry]).some((f: any) => f?.url) || (!hasKnownCodec(entry.formats || [entry]) && entry.url));
    needy.slice(PROBE_LIMIT).forEach(({ entry }) => { entry.mkUnprobed = true; });
    await pool(needy.slice(0, PROBE_LIMIT), PROBE_PARALLEL, async ({ entry }) => {
      const formats: any[] = entry.formats || [entry];
      // yt-dlp lists formats worst to best: probe the best one that is not a still picture (imgur lists its .gif first).
      const picked = [...formats].reverse().find((f: any) => f?.url && !/.(?:gif|png|jpe?g|webp|bmp)(?:[?#]|$)/i.test(f.url)) || formats.find((f: any) => f?.url);
      const shown = options.probeAt?.(picked?.url || entry.url), source = shown ?? (picked?.url || entry.url);
      let relay = options.relay;
      try {
        // Only a list of our own writing: a page can put one in its address too, and that is as good as the page's word.
        const list = Boolean(shown?.startsWith('data:'));
        const sourceUrl = list ? source : validateUrl(source);
        // What a page's list names is never this PC or the LAN, unless the page itself is there.
        if (options.probeAt && !list && !this.options.allowPrivateTargets && !isPrivateTarget(url) && isPrivateTarget(sourceUrl)) throw new CodedError('not-media', text('not-media'));
        if (options.reader && !list) await this.refuseReaderTarget(sourceUrl, 'private-not-checked', options.signal);
        relay ??= lease?.cookieHeader?.(sourceUrl) ? await sessionRelay({ cookies: lease.cookieHeader, allowPrivate: Boolean(this.options.allowPrivateTargets) || isPrivateTarget(sourceUrl) }) : undefined;
        // Locked parts come as a list of their own, by its words.
        const target = !relay ? sourceUrl : list ? wordsLink({ kind: 'hls', text: relay.words(Buffer.from(source.slice(source.indexOf(',') + 1), 'base64').toString('utf8')) }) : relay.at(sourceUrl);
        // A plain file on the read's own origin gets the read's referer (some servers ask for the page a file stands on); anything
        // else what the referer rule allows; never more than ffprobe can send (probeReferer).
        const plainFile = /^https?$/i.test(String((picked ?? entry)?.protocol ?? 'https'));
        const referer = probeReferer(context?.referer, sourceUrl, url, plainFile, context?.userAgent);
        // ffprobe takes no list for one whose name and type both say something else.
        const odd = !shown && /^m3u8/.test(String((picked ?? entry)?.protocol)) && !/\.m3u8?$/i.test(new URL(sourceUrl).pathname);
        const headers = list ? ['-f', 'hls'] : [...(odd ? ['-f', 'hls'] : []), ...(referer ? ['-referer', referer] : []), ...(context?.userAgent ? ['-user_agent', context.userAgent] : []), ...(context?.origin ? ['-headers', `Origin: ${context.origin}\r\n`] : [])];
        let probe: any;
        try {
          probe = JSON.parse(await this.checkTool('ffprobe', ['-v','error','-protocol_whitelist',REMOTE_PROTOCOLS,'-rw_timeout','20000000',...headers,'-show_streams','-show_format','-of','json',target], 30000, undefined, options.signal));
          // A picture format that gave no frame count nor duration (an animated WebP) is read again with its frames counted, to tell a still from an animation.
          if (needsFrameCount(probe)) { try { probe = JSON.parse(await this.checkTool('ffprobe', ['-v','error','-protocol_whitelist',REMOTE_PROTOCOLS,'-rw_timeout','20000000',...headers,'-count_frames','-select_streams','v:0','-show_streams','-show_format','-of','json',target], 30000, undefined, options.signal)); } catch { /* The first answer stands: a still. */ } }
        }
        catch (error) { throw error instanceof CodedError || PROBE_KEEPS_RAW.test(String(error)) ? Object.assign(error as Error, { fromProbe: true }) : new CodedError('not-media', text('not-media')); }
        const { video, audio, duration } = probeVerdict(probe, { live: Boolean(entry.is_live || entry.live_status === 'is_live'), knownDuration: Number(entry.duration) });
        for (const f of formats) { f.vcodec = video?.codec_name || 'none'; f.acodec = audio?.codec_name || 'none'; if (video) { f.height = video.height; f.width = video.width; } }
        entry.duration ||= duration || undefined;
      } catch (error) { entry.mkError = error; }
      finally { if (relay !== options.relay) relay?.close(); }
    });
    if (options.signal?.aborted) throw new Error('Cancelled');
    const media = normalizeMedia(raw, url);
    options.onRaw?.(raw);
    return media;
  }
  /** Waits for one of the two check slots. */
  private async takeSlot(signal?: AbortSignal) {
    while (this.inspectCount >= 2 && !this.closing && !signal?.aborted) {
      await new Promise<void>(resolve => {
        const wake = () => { signal?.removeEventListener('abort', leave); resolve(); };
        const leave = () => { const at = this.inspectWaiters.indexOf(wake); if (at >= 0) this.inspectWaiters.splice(at, 1); resolve(); };
        this.inspectWaiters.push(wake);
        signal?.addEventListener('abort', leave, { once: true });
      });
    }
    if (this.closing) throw new Error(text('app-closing'));
    if (signal?.aborted) throw new Error('Cancelled');
    this.inspectCount++;
  }
  private releaseInspect() { this.inspectCount--; this.inspectWaiters.shift()?.(); }
  private track<T>(promise: Promise<T>): Promise<T> { this.inflight.add(promise); const done = () => this.inflight.delete(promise); promise.then(done, done); return promise; }
  /** What a checked item remembers, so engine.enqueue accepts it and its job downloads with the same request. */
  private register(media: Media[], context?: RequestContext, impersonate?: boolean, streamed?: boolean, found?: { reader: boolean; noAuth: boolean }) {
    media.forEach(item => this.inspected.set(`${item.url}|${item.id}`, { media: item, context: context && (context.referer || context.userAgent || context.cookies) ? context : undefined, impersonate, ...(streamed ? { streamed } : {}), ...(found?.reader ? { reader: true } : {}), ...(found?.noAuth ? { noAuth: true } : {}) }));
  }
  /** A failure as the window and the bridge see it: a code, a plain sentence, the raw text kept as detail. */
  private noUpdate(id?: string): boolean { return id !== undefined && this.updaterSaid.get(id) === false; }
  private coded(error: unknown, id?: string): CodedError & { detail: string } {
    const { code, error: short } = classifyError(error);
    const options = { impersonated: Boolean((error as any)?.impersonated), noUpdate: this.noUpdate(id), notTyped: Boolean((error as any)?.notTyped) };
    const message = error instanceof CodedError ? error.message : code === 'unsupported' ? text('error-page-unreadable') : friendlyError(String(error), options) || short;
    return Object.assign(new CodedError(code, message), { detail: (error as { detail?: string })?.detail ?? errorDetail(error) }, (error as { playlist?: boolean })?.playlist ? { playlist: true } : {});
  }
  inspect(input: unknown, options: CheckOptions = {}): Promise<Media[]> { return this.track(this.guard(() => this.inspectRun(input, options.signal))); }
  private async inspectRun(input: unknown, signal?: AbortSignal): Promise<Media[]> {
    const url = validateUrl(input);
    this.refusePrivate(url);
    if (this.closing) throw new Error(text('app-closing'));
    if (this.inspectCount >= 2) throw new Error(text('checks-busy'));
    this.inspectCount++;
    let lease: AuthLease | undefined;
    const askId = `inspect-${randomUUID()}`;
    try {
      lease = this.options.auth ? await this.options.auth() : undefined;
      // yt-dlp refuses vimeo.com/<id> without a login; the player page works with the vimeo.com referer (the download derives it again).
      const target = vimeoTarget(url);
      const read = await this.withOutdated(askId, () => this.read(target.url, headerArgs({ referer: target.referer }), lease, { referer: target.referer }, { signal }), signal);
      // The player URL is what downloads: the page URL yt-dlp reports needs a login.
      const media = target.url === url ? read.media : read.media.map(item => ({...item, url: target.url}));
      this.register(media, undefined, read.impersonate);
      return media;
    } catch (error) { throw this.coded(drmFailure(error, url), askId); }
    finally { lease?.dispose(); this.outdatedAsked.delete(askId); this.updaterSaid.delete(askId); this.releaseInspect(); }
  }
  /** A page or link on this PC or the LAN is not checked, unless the engine was built for local fixtures. */
  private refusePrivate(url: string) {
    if (!this.options.allowPrivateTargets && isPrivateTarget(url)) throw new CodedError('failed', text('private-not-checked'));
  }
  /** The browser's check: a named extractor first, then the sniffed streams, then the generic extractor. Waits its turn instead of refusing. The items it returns are registered: engine.enqueue accepts them and their jobs keep the request's referer, user agent, impersonation and (only if the request had them) cookies. */
  inspectPage(request: PageRequest, options: CheckOptions = {}): Promise<Media[]> { return this.track(this.guard(() => this.inspectPageRun(request, options))); }
  private async inspectPageRun(request: PageRequest, { signal, reader = false }: CheckOptions): Promise<Media[]> {
    if (!reader && request.all === true && Array.isArray(request.players)) return this.inspectTab(request, signal);
    const page = validateUrl(request.pageUrl);
    this.refusePrivate(page);
    const pagePrivate = isPrivateTarget(page);
    const target = vimeoTarget(page);
    const userAgent = headerValue(request.userAgent);
    const cookies = cleanCookies(request.cookies);
    const wantAll = request.all === true;
    // Raw streams are capped; embedded players come last in the list and must not be cut off by them.
    let rawStreams = 0;
    const streams = (Array.isArray(request.streams) ? request.streams : []).filter((stream: any) => stream?.kind === 'page' || rawStreams++ < 5).slice(0, 8).flatMap((stream: any) => {
      try {
        const url = validateUrl(stream?.url);
        if (!pagePrivate && isPrivateTarget(url)) return [];
        const embed = stream?.kind === 'page';
        // A reader stream carries at most what the referer rule allows (no fragment, the origin elsewhere, nothing from https to http).
        return [{url, embed, referer: reader ? refererFor(headerValue(stream?.referer) || page, url) : stream?.referer === '' ? undefined : headerValue(stream?.referer) || refererFor(page, url)}];
      } catch { return []; }
    });
    await this.takeSlot(signal);
    let lease: AuthLease | undefined;
    const askId = `inspect-${randomUUID()}`;
    try {
      lease = cookies ? cookieLease(this.leaseDirectory, cookies) : this.options.auth ? await this.options.auth() : undefined;
      const read = async (url: string, extra: string[], referer?: string, stream = false, embed = false): Promise<Media[]> => {
        if (signal?.aborted) throw new Error('Cancelled');
        // A stream the page reader found: its address is checked before every tool run (readOnce), and only an https one on the
        // page's own site, or an embed rebuilt from a video ID alone, runs with the saved sign-in (and so does its job).
        const found = reader && stream;
        const noAuth = found && (!/^https:/i.test(url) || !(sameSite(url, page) || (embed && idRebuiltEmbed(url))));
        const readLease = noAuth ? noLease() : lease;
        const result = await this.withOutdated(askId, () => this.read(url, [...extra, ...headerArgs({referer, userAgent})], readLease, {referer, userAgent}, {signal, reader: found}), signal);
        const media = url === target.url && target.url !== page ? result.media.map(item => ({...item, url: target.url})) : result.media;
        this.register(media, {referer, userAgent, cookies}, result.impersonate, url !== target.url, found ? {reader: true, noAuth} : undefined);
        return media;
      };
      let pageFailure: CodedError;
      try { return await read(target.url, ['--ies', 'default,-generic'], target.referer); }
      catch (error) { pageFailure = this.coded(error, askId); }
      // Sign-in comes first: the worker repeats this call with cookies. Once that has failed too, or the
      // site's extractor failed some other way, a stream the player already opened may still work.
      if (pageFailure.code === 'protected' || (pageFailure.code === 'needs-session' && request.cookies === undefined)) throw pageFailure;
      if (!streams.length) { if (pageFailure.code === 'unsupported') return await read(page, []); throw pageFailure; }
      let failure = pageFailure.code === 'unsupported' ? undefined : pageFailure;
      const note = (error: unknown) => { const next = this.coded(error, askId); if (!failure || ['needs-session','protected'].includes(next.code)) failure = next; };
      // A stream the page offered is an address the person never typed: its failures never say "check the link".
      const readStream = (stream: typeof streams[number]) => read(stream.url, stream.embed ? ['--ies', 'default,-generic'] : [], stream.referer, true, stream.embed).catch(error => { throw error && typeof error === 'object' ? Object.assign(error, { notTyped: true }) : error; });
      if (!wantAll) {
        for (const stream of streams) {
          try { return await readStream(stream); } catch (error) { note(error); }
        }
        throw failure;
      }
      // Several players on one page: up to five streams that read, two reads at a time, in page order, without repeats.
      const found: Media[][] = [];
      let successes = 0;
      await pool(streams, STREAM_PARALLEL, async (stream, index) => {
        if (successes >= STREAM_LIMIT) return;
        try { const media = await readStream(stream); if (successes < STREAM_LIMIT) { successes++; found[index] = media; } } catch (error) { note(error); }
      });
      const seen = new Set<string>();
      const media = found.flat().filter(item => { if (!item) return false; const key = `${item.url}|${item.id}`; if (seen.has(key)) return false; seen.add(key); return true; });
      if (!media.length) throw failure;
      return media;
    } catch (error) { throw this.coded(drmFailure(error, page), askId); }
    finally { lease?.dispose(); this.outdatedAsked.delete(askId); this.updaterSaid.delete(askId); this.releaseInspect(); }
  }
  /**
   * The extension's check of a tab: the page's own extractor first, then everything the page's players read. A stream is read at its
   * address; when that fails, from the words the page itself was given (a list made by the page, used up, expired or answered to a POST).
   * A picture and a sound that belong together become one film, variants vanish into their master, and the film the person is watching
   * comes first.
   */
  private async inspectTab(request: PageRequest, signal?: AbortSignal): Promise<Media[]> {
    const page = validateUrl(request.pageUrl);
    this.refusePrivate(page);
    const allowPrivate = isPrivateTarget(page);
    const target = vimeoTarget(page);
    const userAgent = headerValue(request.userAgent), cookies = cleanCookies(request.cookies), asked = request.cookies !== undefined;
    const players = readPlayers(request.players);
    const title = typeof request.pageTitle === 'string' ? request.pageTitle.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 300) : '';
    const read0 = readStreams(request.streams, page, { allowPrivate, header: headerValue });
    // What the watched player's own frame asked for first, then what the page itself did, then the other frames.
    const near = ({ frame }: PageStream) => players[0]?.frame === undefined || frame === players[0].frame ? 0 : frame === 0 ? 1 : 2;
    const all = read0.map((stream, index) => ({ stream, index })).sort((a, b) => near(a.stream) - near(b.stream) || a.index - b.index).map(({ stream }) => stream);
    const passes = asked ? cleanPasses(request.streams ?? [], page) : [];
    const embeds = all.filter(stream => stream.kind === 'page'), maybes = all.filter(stream => stream.kind === 'maybe' && !stream.unsure);
    const unsure = withoutChildren(all.filter(stream => stream.unsure)).slice(0, 5);
    const found = withoutChildren(all.filter(stream => stream.kind !== 'page' && stream.kind !== 'maybe' && !stream.unsure));
    // The file that the watched player names comes first: a page full of films must not push it out.
    const watched = players[0]?.src ? atAddress(found, players[0].src, stream => stream.url) : undefined;
    const plain = watched ? [watched, ...found.filter(stream => stream !== watched)] : found;
    // A list with no name is worth a look only while no master is known, and then before the variants it may name. Players of other sites keep a place.
    const queue = [...(plain.some(stream => stream.list?.master) ? [] : maybes.slice(0, 3)), ...plain.slice(0, 8), ...embeds.slice(0, 4), ...plain.slice(8), ...embeds.slice(4)].slice(0, 16);
    // Lists the page made up: their words by the address that stands for them.
    const words = new Map<string, string>();
    for (const { url, list } of all) if (list && !list.master) { words.set(wordsLink(list), list.text); if (url.startsWith('blob:')) words.set(standInFor(url), list.text); }
    await this.takeSlot(signal);
    // The reader is kept as a promise: two lists read side by side must not start one each.
    let lease: AuthLease | undefined, relay: SessionRelay | undefined, reader: Promise<SessionRelay> | undefined;
    const askId = `inspect-${randomUUID()}`;
    const enough = new AbortController();
    const stopAll = () => enough.abort();
    signal?.addEventListener('abort', stopAll, { once: true });
    let more: ReturnType<typeof setTimeout> | undefined;
    const limit = new AbortController(), whole = signal ? AbortSignal.any([signal, limit.signal]) : limit.signal;
    const last = setTimeout(() => { limit.abort(); stopAll(); }, TAB_LIMIT_MS);
    try {
      if (passes.length) relay = await sessionRelay({ passes, allowPrivate, ...(cookies ? { cookies: url => scopedCookieHeader(cookies, url) } : {}) });
      lease = cookies ? cookieLease(this.leaseDirectory, cookies) : this.options.auth ? await this.options.auth() : undefined;
      let failure: CodedError | undefined;
      const note = (error: unknown) => { const next = this.coded(error, askId); if (!failure || ['needs-session', 'protected'].includes(next.code)) failure = next; };
      const readPage = async (extra: string[]) => {
        const result = await this.withOutdated(askId, () => this.read(target.url, [...extra, ...headerArgs({ referer: target.referer, userAgent })], lease, { referer: target.referer, userAgent }, { signal: whole }), whole);
        const media = target.url !== page ? result.media.map(item => ({ ...item, url: target.url })) : result.media;
        this.register(media, { referer: target.referer, userAgent, cookies }, result.impersonate, false);
        return media;
      };
      const reads: TabRead[] = [], locked: PageStream[] = [];
      // The first piece of a stitched film is an advert: the longest one tells what the film is like.
      const read = new Map<string, PageList>();
      const placed = byAddress(all, stream => stream.url);
      const listAt = (address: string, from: PageStream) => atAddress(placed(address).filter(other => other.list && (speaksFor(other, from) || speaksFor(from, other))), address, other => other.url)?.list ?? read.get(address);
      const stitchedAt = (address: string, from: PageStream) => { const list = listAt(address, from); return list?.kind === 'hls' && isStitched(list.text) ? tellingPart(list.text) : undefined; };
      const lengthOf = (stream: PageStream) => stream.list?.duration ?? stream.list?.children.map(child => listAt(child, stream)?.duration).find(Boolean);
      const readOne = async (stream: PageStream) => {
        const made = !/^https?:/i.test(stream.url), embed = stream.kind === 'page';
        const context = { referer: stream.referer, userAgent, origin: stream.origin };
        const options = { signal: enough.signal, relay: embed ? undefined : relay };
        // Nobody heard this list (a worker read it, or it was read before we came): its words are asked for once, they tell the length and whether adverts are put into it.
        if (stream.kind === 'hls' && !stream.list && !made && !enough.signal.aborted) {
          reader ??= relay ? Promise.resolve(relay) : sessionRelay({ allowPrivate, ...(cookies ? { cookies: url => scopedCookieHeader(cookies, url) } : {}) });
          const headers = { 'User-Agent': userAgent ?? 'Mozilla/5.0', ...(stream.referer ? { Referer: stream.referer } : {}), ...(stream.origin ? { Origin: stream.origin } : {}) };
          const asks = await reader, list = await asks.list(stream.url, headers, LIST_WAIT_MS), child = list?.children[0];
          if (list) stream.list = list;
          const inner = child && !listAt(child, stream) ? await asks.list(child, headers, LIST_WAIT_MS) : null;
          if (inner) read.set(child!, inner);
          // Only the still pictures of a film.
          if (enough.signal.aborted || list?.still) return;
        }
        const length = lengthOf(stream);
        const take = (raw: any, found: Media[], impersonate: boolean, fromWords: boolean) => {
          // Some lists are read without their length, others with whole seconds only: the words the page got tell it.
          const media = length && found.length === 1 && !found[0].isLive && (!found[0].duration || Math.abs(found[0].duration - length) < 1) ? [{ ...found[0], duration: length }] : found;
          reads.push({ raw, media, stream, impersonate, words: fromWords });
          more ??= setTimeout(stopAll, TAB_MORE_MS);
        };
        try {
          // Copy protection is said by the list itself: no tool is given the film.
          if (stream.list?.locked || stream.list?.children.some(child => listAt(child, stream)?.locked)) { locked.push(stream); throw new CodedError('protected', text('error-drm')); }
          if (!made) {
            try {
              let raw: any;
              const result = await this.withOutdated(askId, () => this.read(stream.url, [...(embed ? ['--ies', 'default,-generic'] : []), ...headerArgs(context)], lease, context, { ...options, probeAt: address => stitchedAt(address, stream), onRaw: answer => { raw = answer; } }), enough.signal);
              // An address that answers a plain visit with something else than the list the player got is not this film.
              const listed = !stream.list || (Array.isArray(raw?.formats) && raw.formats.some((format: any) => /^(?:m3u8|http_dash)/.test(String(format?.protocol)) || stream.list?.kind === 'dash'));
              if (!listed) throw new Error(NOT_IT);
              return take(raw, result.media, result.impersonate, false);
            } catch (error) {
              if (enough.signal.aborted) return;
              // A robot check is the server's answer: no session and no words of the page are used past it.
              if (namesRobotCheck(error)) throw error;
              const code = this.coded(error, askId).code;
              // Refused to us but not to the page: its session is asked for once, before the page's words are used without it.
              if (!asked && refusedToUs(error)) throw new CodedError('needs-session', text('error-needs-signin'));
              if (!stream.list || code === 'protected' || (code === 'needs-session' && !asked)) throw error;
            }
          }
          const result = await this.readWords(page, stream, words, context, lease, enough.signal, relay);
          take(result.raw, result.media, false, true);
        } catch (error) { if (!enough.signal.aborted && stream.kind !== 'maybe') note(error && typeof error === 'object' ? Object.assign(error, { notTyped: true }) : error); }
      };
      // The page's own extractor and the best stream start together; a page yt-dlp knows wins.
      const first = queue.shift();
      const early = first ? readOne(first) : undefined;
      try {
        const media = await readPage(['--ies', 'default,-generic']);
        stopAll();
        await early;
        return media;
      } catch (error) {
        const known = this.coded(error, askId);
        // Sign-in comes first: the worker repeats this call with cookies. Once that has failed too, a stream the player already opened may still work.
        if (known.code === 'protected' || (known.code === 'needs-session' && !asked)) { stopAll(); await early; throw known; }
        if (known.code !== 'unsupported') failure ??= known;
      }
      await early;
      const formatsOf = (read: { raw: any }): string[] => (Array.isArray(read.raw?.formats) ? read.raw.formats : []).map((format: any) => String(format?.url ?? ''));
      const taken = new Map<unknown, (url: string) => string[]>(), formatsAt = (read: { raw: any }) => taken.get(read.raw) ?? taken.set(read.raw, byAddress(formatsOf(read), url => url)).get(read.raw)!;
      let used = 1;
      await pool(queue, STREAM_PARALLEL, async stream => {
        if (enough.signal.aborted || used >= TAB_READS) return;
        // A variant of a list that was read meanwhile.
        if (reads.some(read => speaksFor(read.stream, stream) && (formatsOf(read).includes(stream.url) || formatsAt(read)(stream.url).length === 1))) return;
        used++;
        await readOne(stream);
      });
      // What nobody can be sure of, while a player shows something that nothing read so far is as long as.
      const plays = (read: TabRead) => read.media.some(media => players.some(player => (read.stream.unsure ? isPlayed : fitsPlayer)({ media, stream: read.stream }, player)));
      if (unsure.length && players.some(player => player.duration || player.src || player.live) && !reads.some(plays) && !enough.signal.aborted) {
        await pool(unsure, STREAM_PARALLEL, readOne);
        for (const read of reads.filter(read => read.stream.unsure && !plays(read))) reads.splice(reads.indexOf(read), 1);
      }
      // A new player stands in the old one's place, and what it shows is not as long as the film before it: that one is not meant any more.
      if (players[0]?.duration) for (const read of reads.filter(read => read.stream.before && read.media.every(media => media.duration) && !plays(read))) reads.splice(reads.indexOf(read), 1);
      // A sound or a silent picture next to a locked list of the same frame is the other half of a locked film, if it is as long.
      const half = (read: TabRead) => (read.stream.kind === 'hls' || read.stream.kind === 'dash') && read.media.every(media => !media.hasVideo || !media.hasAudio);
      const other = (read: TabRead, film: PageStream) => film.frame === read.stream.frame && read.media.some(media => !media.duration || !lengthOf(film) || close(media.duration, lengthOf(film)!));
      for (const read of reads.filter(read => half(read) && locked.some(film => other(read, film)))) reads.splice(reads.indexOf(read), 1);
      if (signal?.aborted) throw new Error('Cancelled');
      // A film that opens only for the visitor: the worker asks again, with the page's session for this one check.
      if (!asked && failure?.code === 'needs-session' && !reads.some(read => read.stream.kind !== 'page')) throw failure;
      if (!reads.length) {
        // Nothing the player opened can be read: the page itself may still name its film.
        const reason = failure;
        if (!reason || !(['protected', 'needs-session'].includes(reason.code) || namesRobotCheck((reason as { detail?: string }).detail ?? ''))) { try { return await readPage([]); } catch (error) { if (!reason) throw error; } }
        throw reason;
      }
      return this.offerTab(reads.sort((a, b) => all.indexOf(a.stream) - all.indexOf(b.stream)), players, { page, title, userAgent, cookies, words, listAt, allowPrivate });
    } catch (error) { throw this.coded(limit.signal.aborted && !signal?.aborted ? new CodedError('failed', text('job-timed-out')) : drmFailure(error, page), askId); }
    finally { clearTimeout(more); clearTimeout(last); signal?.removeEventListener('abort', stopAll); lease?.dispose(); relay?.close(); void reader?.then(one => one.close(), () => { /* It never opened. */ }); this.outdatedAsked.delete(askId); this.updaterSaid.delete(askId); this.releaseInspect(); }
  }
  /** Reads a list from the words the page's own player got, as page-lists.ts wrote them anew. */
  private async readWords(page: string, stream: PageStream, words: Map<string, string>, context: RequestContext, lease: AuthLease | undefined, signal: AbortSignal, relay?: SessionRelay) {
    const list = stream.list!;
    // Only its first part would be saved again and again.
    if (list.live && !list.master) throw new Error(NOT_IT);
    fs.mkdirSync(this.options.data, { recursive: true });
    const file = path.join(this.options.data, `list-${randomUUID()}.json`);
    let raw: any;
    try {
      fs.writeFileSync(file, JSON.stringify({ _type: 'url', url: wordsLink(list) }), { mode: 0o600 });
      raw = JSON.parse(await this.checkTool('yt-dlp', [...this.baseArgs(), ...headerArgs(context), '--skip-download', '--dump-single-json', '--load-info-json', file], 90000, lease, signal));
    } finally { fs.rmSync(file, { force: true }); }
    const url = /^https?:/i.test(stream.url) ? stream.url : stream.page ?? page;
    Object.assign(raw, { webpage_url: url, original_url: url, extractor: 'generic', extractor_key: 'Generic', title: '', id: createHash('sha256').update(list.text).digest('hex').slice(0, 24) });
    // A master's length is that of the variant whose words are here.
    raw.duration ||= list.duration ?? list.children.map(child => words.get(child)).map(text => [...(text ?? '').matchAll(/^#EXTINF:([\d.]+)/gm)].reduce((sum, match) => sum + Number(match[1]), 0)).find(Boolean);
    if (list.live) raw.is_live = true;
    // A list that only this app has is shown to the probe by its words.
    const probeAt = (address: string) => { const known = words.get(address); return known ? tellingPart(known) ?? wordsLink({ kind: 'hls', text: known }) : undefined; };
    let answer: any;
    const media = await this.finishRead(raw, url, lease, context, { signal, probeAt, relay, reader: false, onRaw: result => { answer = result; } });
    return { raw: answer, media };
  }
  /** Turns what a tab check read into the items the panel shows, and remembers how to save each of them. */
  private offerTab(reads: TabRead[], players: ReturnType<typeof readPlayers>, about: { page: string; title: string; userAgent?: string; cookies?: string; words: Map<string, string>; listAt: (url: string, from: PageStream) => PageList | undefined; allowPrivate: boolean }): Media[] {
    const byMedia = new Map<Media, { reads: TabRead[]; sound?: TabRead }>();
    let items: FoundItem[] = reads.flatMap(read => read.media.map(media => { byMedia.set(media, { reads: [read] }); return { media, stream: read.stream }; }));
    items = dropTwins(items, item => { const raw = byMedia.get(item.media)!.reads[0].raw; return Array.isArray(raw?.formats) ? raw.formats.map((format: any) => String(format?.url ?? '')) : []; });
    for (let pair = pairUp(items); pair; pair = pairUp(items)) {
      const pictures = pair.pictures.map(index => items[index]), sound = items[pair.sound];
      const media: Media = { ...pictures[0].media, id: `${pictures[0].media.id}+${sound.media.id}`.slice(0, 200), hasAudio: true, heights: [...new Set(pictures.flatMap(item => item.media.heights))].sort((a, b) => b - a), sizes: {} };
      byMedia.set(media, { reads: pictures.map(item => byMedia.get(item.media)!.reads[0]), sound: byMedia.get(sound.media)!.reads[0] });
      const joined = new Set([...pictures, sound]);
      items = items.map(item => item === pictures[0] ? { media, stream: item.stream } : item).filter(item => !joined.has(item));
    }
    items = orderItems(items, players);
    const names = new Map<string, number>();
    return items.map(({ media, stream }) => {
      const { reads: parts, sound } = byMedia.get(media)!;
      const headers = (read: TabRead) => ({ ...(read.stream.referer ? { Referer: read.stream.referer } : {}), ...(read.stream.origin ? { Origin: read.stream.origin } : {}), ...(about.userAgent ? { 'User-Agent': about.userAgent } : {}) });
      const only = Boolean(sound) || parts[0].words;
      // A plain file or list named only by its address takes the page's name; a second one gets a number.
      const base = (() => { try { return decodeURIComponent(new URL(stream.url).pathname.split('/').pop() || '').replace(/\.[^.]*$/, ''); } catch { return ''; } })();
      const named = String(media.title || '').replace(/ \d{4}-\d\d-\d\d \d\d:\d\d$/, '');
      const ownName = media.site.toLowerCase() !== 'generic' || (named !== base && named !== 'Untitled media' && !/^(?:master|index|playlist|manifest|media|video)?$/i.test(named));
      let title = ownName || !about.title ? media.title || about.title || 'Untitled media' : about.title;
      const count = (names.get(title) || 0) + 1;
      names.set(title, count);
      if (count > 1) title = `${title} (${count})`;
      const info = stream.kind === 'page' || media.playlistIndex ? undefined : keptInfo([...parts.map(read => ({ raw: read.raw, headers: headers(read), picture: Boolean(sound) })), ...(sound ? [{ raw: sound.raw, headers: headers(sound), sound: true }] : [])], { allowPrivate: about.allowPrivate, lists: about.words, title, duration: media.duration, live: Boolean(media.isLive) });
      const ref = randomUUID();
      const lists = [stream.list, ...(stream.list?.children ?? []).map(child => about.listAt(child, stream))].filter(list => list !== undefined);
      // A DASH film goes piece by piece only when yt-dlp could not put its periods together: then no quality of it is as long as the film.
      const whole = (list: PageList) => { const lengths = [parts[0].raw?.formats ?? parts[0].raw].flat().map((format: any) => (format?.fragments ?? []).reduce((sum: number, one: any) => sum + (Number(one?.duration) || 0), 0)); return lengths.every(length => length >= (list.duration ?? 0) * 0.9); };
      const cut = lists.find(list => isStitched(list.text) && !(list.kind === 'dash' && (list.live || whole(list)))), rounded = !cut && lists.some(list => list.kind === 'hls' && !list.master && roundedLengths(list.text));
      this.kept.set(ref, { info, film: `${media.url}|${media.id}`, ...(cut ? { pieces: true, ...(cut.kind === 'dash' ? { words: cut.text } : {}) } : {}), ...(rounded ? { rounded } : {}), only, stream: stream.kind !== 'page', hls: stream.kind !== 'page' && parts.every(part => [part.raw?.formats ?? part.raw].flat().every((format: any) => /^m3u8/.test(format?.protocol ?? ''))), origin: stream.origin, referer: stream.referer ?? '', impersonate: parts[0].impersonate, duration: media.duration });
      for (const key of this.kept.keys()) { if (this.kept.size <= KEPT_LIMIT) break; this.kept.delete(key); }
      const item = { ...media, title, ref };
      this.register([item], { referer: stream.referer, userAgent: about.userAgent, cookies: about.cookies, origin: stream.origin }, parts[0].impersonate, true);
      return item;
    }).filter(item => { const kept = this.kept.get(item.ref); return !kept?.only || Boolean(kept.info); });
  }
  enqueue(items: {media: Media; format: Format; quality: number}[]) { return this.guard(() => this.enqueueRun(items)); }
  private enqueueRun(items: {media: Media; format: Format; quality: number}[]) {
    if (this.closing) throw new Error(text('app-closing'));
    if (!Array.isArray(items) || items.length > 100) throw new Error(text('enqueue-too-many'));
    const contexts = new Map<string, RequestContext>();
    const pending = items.map(item => {
      const known = this.inspected.get(`${item.media?.url}|${item.media?.id}`);
      if (!known) throw new Error(text('enqueue-check-again'));
      const media = known.media;
      if (item.format !== 'mp3' && item.format !== 'mp4') throw new Error(text('choose-format'));
      if (item.format === 'mp3' && (!media.hasAudio || ![128,192,256,320].includes(item.quality))) throw new Error(text('choose-audio-quality'));
      if (item.format === 'mp4' && (!media.hasVideo || (item.quality !== 0 && !media.heights.includes(item.quality)))) throw new Error(text('choose-video-quality'));
      const jobId = randomUUID();
      const context = known.context || known.impersonate ? {...known.context, ...(known.impersonate ? {impersonate: true} : {})} : undefined;
      if (context) contexts.set(jobId, context);
      return {...media, jobId, format: item.format, quality: item.quality, status: 'queued' as const, progress: 0, directory: this.directory, createdAt: new Date().toISOString(), ...(context ? {hasContext: Boolean(known.context), hadCookies: Boolean(known.context?.cookies)} : {}), ...(known.impersonate ? {impersonate: true} : {}), ...(known.streamed ? {streamed: true} : {}), ...(known.reader ? {readerFound: true} : {}), ...(known.noAuth ? {noAuth: true} : {})};
    });
    contexts.forEach((context, jobId) => this.contexts.set(jobId, context));
    this.jobs.unshift(...pending);
    this.prune();
    this.changed(); this.pump();
  }
  /** Starts a browser download with no prior inspect. A META line corrects the job while it runs. */
  enqueueDirect(request: DirectRequest): string { return this.guard(() => this.enqueueDirectRun(request)); }
  refererOf(jobId: string): string | undefined { const context = this.contexts.get(jobId); return context && (context.referer ?? ''); }
  private enqueueDirectRun(request: DirectRequest): string {
    if (this.closing) throw new Error(text('app-closing'));
    const mapped = vimeoTarget(validateUrl(request.url)), url = mapped.url;
    const format = request.format, quality = request.quality;
    if (format !== 'mp3' && format !== 'mp4') throw new Error(text('choose-format'));
    if (format === 'mp3' ? ![128,192,256,320].includes(quality as number) : !(Number.isInteger(quality) && (quality as number) >= 0 && (quality as number) <= 8640)) throw new Error(text('choose-quality'));
    const playlistIndex = request.playlistIndex === undefined || request.playlistIndex === null ? 1 : request.playlistIndex as number;
    if (!Number.isInteger(playlistIndex) || playlistIndex < 1) throw new Error(text('choose-item'));
    const pageUrl = request.pageUrl ? validateUrl(request.pageUrl) : undefined;
    if (isPrivateTarget(url) && !(pageUrl && isPrivateTarget(pageUrl))) throw new CodedError('failed', text('private-not-downloaded'));
    // What the check read is gone (the app was started again, or many checks came after it): the address alone may be a picture without its
    // sound, or a page with another film. The page is checked again instead.
    if ((request.ref ?? '') !== '' && !(typeof request.ref === 'string' && this.kept.has(request.ref))) throw new CodedError('check-again', text('enqueue-check-again'));
    const ref = request.ref ? String(request.ref) : undefined, kept = ref ? this.kept.get(ref) : undefined;
    // The check asked with a referer that worked: the download says the same.
    const known = kept?.referer ?? request.referer;
    const read = this.readContext({...request, sent: request.sent as any, referer: known || mapped.referer || (known !== '' && pageUrl && pageUrl !== url ? refererFor(pageUrl, url) : undefined)}, url);
    const context = kept?.origin || kept?.impersonate ? {...read, ...(kept.origin ? {origin: kept.origin} : {}), ...(kept.impersonate ? {impersonate: true} : {})} : read;
    const same = this.jobs.find(j => (j.ref === ref || (j as any).film === (kept?.film ?? '')) && j.url === url && j.format === format && j.quality === quality && j.playlistIndex === playlistIndex && running.has(j.status));
    if (same) return same.jobId;
    const site = new URL(url).hostname;
    const title = (typeof request.title === 'string' ? request.title.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 300) : '') || site;
    const thumbnail = safeThumbnail(request.thumbnail);
    const jobId = randomUUID();
    this.jobs.unshift({id: jobId, url, title, thumbnail, site, heights: quality && format === 'mp4' ? [quality as number] : [], hasAudio: true, hasVideo: format === 'mp4', playlistIndex, jobId, format, quality: quality as number, status: 'queued', progress: 0, directory: this.directory, createdAt: new Date().toISOString(), live: request.live === true, ...(ref ? {ref, film: kept?.film, ...(kept?.only ? {refOnly: true} : {}), ...(kept?.pieces && !request.live ? {pieces: true} : {})} : {}), ...(kept?.duration && !request.live ? {duration: kept.duration, ...(kept.stream ? {streamSeconds: kept.duration, ...(kept.rounded ? {roughly: true} : {})} : {})} : {}), fromBrowser: true, hasContext: Boolean(context), hadCookies: Boolean(context?.cookies)});
    if (context) this.contexts.set(jobId, context);
    this.prune();
    this.changed(); this.pump();
    return jobId;
  }
  private get leaseDirectory() { return path.join(this.options.data, 'accounts'); }
  private readContext(input: RequestContext, url: string): RequestContext | undefined {
    const cookies = cleanCookies(input.cookies), sent = cleanPasses(input.sent, url);
    const context = {referer: headerValue(input.referer), userAgent: headerValue(input.userAgent), cookies, ...(sent.length ? {sent} : {})};
    return context.referer || context.userAgent || context.cookies || sent.length ? context : undefined;
  }
  setDirectory(directory: string) { this.directory = directory; this.changed(); }
  clearHistory() { this.jobs = this.jobs.filter(j => j.status !== 'done' && j.status !== 'cancelled'); this.changed(); }
  cancel(id: string) {
    const job = this.jobs.find(j => j.jobId === id);
    if (!job || job.status === 'done') return;
    if (this.saving.has(id)) throw this.localized(new Error(text('job-saving')));
    clearTimeout(this.retryTimers.get(id)); this.retryTimers.delete(id);
    job.status = 'cancelled'; job.speed = undefined; job.eta = undefined; job.speedBps = undefined; job.etaSeconds = undefined;
    this.contexts.delete(id);
    this.kill(id); if (!this.active.has(id)) this.removeWork(job); this.changed(); this.pump();
  }
  /** Drops a row that is not running, with its request context and its own work folder. A saved file is never touched. */
  remove(id: string) { this.guard(() => this.removeRun(id)); }
  private removeRun(id: string) {
    const job = this.jobs.find(j => j.jobId === id);
    if (!job) return;
    if (!['error', 'cancelled', 'interrupted', 'paused', 'done'].includes(job.status) || this.active.has(id)) throw new Error(text('remove-running'));
    clearTimeout(this.retryTimers.get(id)); this.retryTimers.delete(id);
    this.removeWork(job);
    this.contexts.delete(id); this.outdatedAsked.delete(id); this.updaterSaid.delete(id);
    this.jobs = this.jobs.filter(j => j !== job);
    this.changed();
  }
  pause(id: string) { this.guard(() => this.pauseRun(id)); }
  private pauseRun(id: string) {
    const job = this.jobs.find(j => j.jobId === id);
    if (!job || !running.has(job.status)) return;
    if (job.live) throw new Error(text('recording-no-pause'));
    if (this.saving.has(id)) throw new Error(text('job-saving'));
    clearTimeout(this.retryTimers.get(id)); this.retryTimers.delete(id);
    job.status = 'paused'; job.speed = undefined; job.eta = undefined; job.speedBps = undefined; job.etaSeconds = undefined; job.error = undefined;
    this.kill(id); this.changed();
  }
  /** Ends a recording and saves what was captured. The flag goes first so the kill is not read as a failure. */
  stop(id: string) { this.guard(() => this.stopRun(id)); }
  private stopRun(id: string) {
    const job = this.jobs.find(j => j.jobId === id);
    if (!job?.live || !running.has(job.status)) throw new Error(text('recording-stop-only'));
    if (job.status === 'queued') { this.cancel(id); return; }
    if (job.status !== 'downloading') return;
    this.stopping.add(id);
    this.kill(id);
  }
  retry(id: string, input?: RequestContext) { this.guard(() => this.retryRun(id, input)); }
  private retryRun(id: string, input?: RequestContext) {
    const job = this.jobs.find(j => j.jobId === id);
    if (!job || !['error', 'cancelled', 'interrupted', 'paused', 'reconnecting'].includes(job.status) || this.active.has(id)) throw new Error(text('retry-wait'));
    const captured = this.capture(job);
    if (job.live && !captured) throw new Error(text('recording-no-restart'));
    const context = input ? this.readContext(input, job.url) : undefined;
    if (job.hadCookies && !context?.cookies && !this.contexts.get(id)?.cookies && !captured) throw new CodedError('needs-session', text('retry-reopen-page'));
    // The referer it was started with is the one that worked.
    const before = this.contexts.get(id);
    if (context) this.contexts.set(id, {...before, ...context, ...(before ? {referer: before.referer} : {})});
    clearTimeout(this.retryTimers.get(id)); this.retryTimers.delete(id);
    if (!job.resumable) job.directory = this.directory;
    // What was found out about its pieces may have been a bad moment of the server's.
    if ((job as any).whole || (job as any).pieces) { (job as any).whole = undefined; (job as any).pieces = job.live ? undefined : true; }
    job.status = 'queued'; job.error = undefined; job.detail = undefined; job.code = undefined; job.file = undefined; job.retryCount = 0; job.retryAt = undefined;
    this.changed(); this.pump();
  }
  /** Retries every interrupted and paused job. One that cannot be retried (a recording with nothing saved, a session that must be reopened) stays as it is. */
  resumeAll(): void {
    for (const job of [...this.jobs].reverse()) {
      if (!['interrupted', 'paused'].includes(job.status)) continue;
      try { this.retry(job.jobId); } catch { /* Stays interrupted; its own Retry explains why. */ }
    }
  }
  private pump() {
    if (this.closing) return;
    // A recording can run for hours, so only ordinary downloads count against the two workers.
    let workers = [...this.active.keys()].filter(id => !this.jobs.find(j => j.jobId === id)?.live).length;
    for (const job of [...this.jobs].reverse()) {
      if (job.status !== 'queued' || this.active.has(job.jobId)) continue;
      if (!job.live && workers >= 2) continue;
      if (!job.live) workers++;
      const promise = this.run(job).finally(() => { this.active.delete(job.jobId); this.pump(); });
      this.active.set(job.jobId, promise);
    }
  }
  private check(job: Job) { if (['cancelled','paused'].includes(job.status) || (this.closing && !job.live)) throw new Error('Cancelled'); }
  private workPath(job: Job) {
    if (!/^[a-f0-9-]{36}$/i.test(job.jobId) || !path.isAbsolute(job.directory)) throw new Error(text('job-saved-invalid'));
    return path.join(job.directory, `.mk-download-${job.jobId}`);
  }
  private ownedWork(job: Job) {
    const work = this.workPath(job);
    if (!fs.existsSync(work)) return undefined;
    if (fs.lstatSync(work).isSymbolicLink()) throw new Error(text('job-scratch-link'));
    const owner = JSON.parse(fs.readFileSync(path.join(work, 'owner.json'), 'utf8'));
    if (owner.jobId !== job.jobId || owner.url !== job.url || owner.format !== job.format || owner.quality !== job.quality) throw new Error(text('job-saved-mismatch'));
    return work;
  }
  private removeWork(job: Job) {
    try { const work = this.ownedWork(job); if (work) fs.rmSync(work, {recursive:true,force:true,maxRetries:3,retryDelay:100}); job.resumable = false; } catch { /* Never delete a directory whose ownership cannot be verified. */ }
  }
  private largestMedia(work: string) {
    let best: {file: string; size: number} | undefined;
    for (const name of fs.readdirSync(work)) {
      if (name === 'owner.json' || /^complete\.|\.(ytdl|temp|json|vtt|srt|jpe?g|png|webp)$/i.test(name)) continue;
      const file = path.join(work, name);
      const stat = fs.statSync(file);
      if (stat.isFile() && stat.size > 0 && stat.size > (best?.size ?? 0)) best = {file, size: stat.size};
    }
    return best;
  }
  /** Deletes every file in the work folder whose extension (after .part, .ytdl and -FragN) is off yt-dlp's list. True when one was found. */
  private removeOddFiles(work: string): boolean {
    let found = false;
    let entries: fs.Dirent[] = [];
    try { entries = fs.readdirSync(work, { withFileTypes: true }); } catch { return false; }
    for (const entry of entries) {
      if (!entry.isFile() && !entry.isSymbolicLink()) continue;
      let base = entry.name;
      while (WORK_SUFFIX.test(base)) base = base.replace(WORK_SUFFIX, '');
      const dot = base.lastIndexOf('.');
      if (dot < 0 || !ytdlpRefusesExt(base.slice(dot + 1))) continue;
      found = true;
      try { fs.rmSync(path.join(work, entry.name), { force: true, maxRetries: 3, retryDelay: 100 }); } catch (error) { console.warn(`[engine] could not delete ${entry.name}: ${String(error)}`); }
    }
    return found;
  }
  /** What a recording left in its work folder, if anything. */
  private capture(job: Job) {
    if (!job.live) return undefined;
    try { const work = this.ownedWork(job); return work ? this.largestMedia(work) : undefined; } catch { return undefined; }
  }
  /** A live job's numbers come from its file: ffmpeg reports nothing to yt-dlp's progress line. */
  private watchRecording(job: Job, work: string) {
    let started: number | undefined;
    const tick = () => {
      const found = job.live ? this.largestMedia(work) : undefined;
      if (!found) return;
      started ??= Date.now();
      job.bytes = found.size; job.elapsed = Math.round((Date.now() - started) / 1000);
      this.changed(false);
    };
    const timer = setInterval(() => { try { tick(); } catch { /* A renamed .part or a removed folder. */ } }, 2000);
    timer.unref?.();
    return () => { clearInterval(timer); try { tick(); } catch { /* The folder went with a cancel. */ } };
  }
  /** Runs yt-dlp. For a recording, any end at all (Stop, a dropped connection, Quit) means "save what was captured". */
  private async download(job: Job, work: string): Promise<string> {
    const context = this.contexts.get(job.jobId);
    // The lease is per run and passed down, so the Accounts session never joins this run.
    const lease = context?.cookies ? cookieLease(this.leaseDirectory, context.cookies) : undefined;
    const unwatch = this.watchRecording(job, work);
    let relay: SessionRelay | undefined;
    let source = '', failure: unknown, lastBytes: unknown, thrown = false, normalRun = false, again = false, pieces: Awaited<ReturnType<Engine['pieceInfo']>>;
    try {
      const kept = job.ref ? this.kept.get(job.ref) : undefined;
      // The page's pass, and the cookies of a recording: yt-dlp would put those on ffmpeg's command line.
      // A stitched film's list is read through it too.
      // The cookies of a recording whose address nobody has checked yet: when it is a plain stream, what it says about itself is read first.
      let recorded: any;
      if (job.live && context?.cookies && !kept?.stream) {
        const raw = JSON.parse(await this.execute(job.jobId, 'yt-dlp', infoArgs(this.baseArgs(), job, context), undefined, 90000, lease));
        this.check(job);
        if (/^generic$/i.test(String(raw.extractor_key))) recorded = raw;
      }
      if (context?.sent || (job as any).pieces || recorded || (job.live && context?.cookies && kept?.stream)) relay = await sessionRelay({ passes: context?.sent, allowPrivate: Boolean(this.options.allowPrivateTargets) || isPrivateTarget(job.url), ...(context?.cookies ? { cookies: url => scopedCookieHeader(context.cookies!, url) } : {}) });
      const own = relay ? { ...job, url: relay.at(job.url) } : job;
      // A link whose extension yt-dlp refuses: read its info, rewrite the names ourselves, and download from that file with the guard still on.
      let infoFile: string | undefined;
      const writeInfo = (info: any) => { infoFile = path.join(work, 'info.json'); fs.writeFileSync(infoFile, JSON.stringify(relay ? throughRelay(info, relay) : info), { mode: 0o600 }); };
      if (job.ref && !kept && (job as any).refOnly) throw new CodedError('failed', text('retry-reopen-page'));
      if (recorded) {
        const headers = { ...(context?.referer ? { Referer: context.referer } : {}), ...(context?.origin ? { Origin: context.origin } : {}), ...(context?.userAgent ? { 'User-Agent': context.userAgent } : {}) };
        const info = keptInfo([{ raw: recorded, headers }], { allowPrivate: Boolean(this.options.allowPrivateTargets) || isPrivateTarget(job.url), lists: new Map(), title: job.title, live: true });
        if (!info) throw new Error(text('job-no-complete-file'));
        writeInfo(info);
      } else if (kept?.info && (kept.only || (job as any).fromKept)) {
        writeInfo(kept.info);
      } else if ((job as any).unsafeExt && !job.live) {
        const answer = await this.execute(job.jobId, 'yt-dlp', infoArgs(this.baseArgs(), own, context), undefined, 90000, lease);
        const raw = JSON.parse(relay?.real(answer) ?? answer);
        this.check(job);
        const info = safeInfo(raw, { allowPrivate: Boolean(this.options.allowPrivateTargets) || isPrivateTarget(job.url), allowCookies: Boolean(context?.cookies) });
        // The run from info.json never opens job.url: it fetches these format addresses. For a reader find each one is checked like job.url.
        if ((job as any).readerFound && !this.options.allowPrivateTargets) { info.formats = await this.readerFormats(info.formats); this.check(job); }
        writeInfo(info);
      }
      if ((job as any).pieces && !job.live) {
        pieces = await this.pieceInfo(job, work, kept, context, relay!, lease);
        this.check(job);
        const seconds = pieces?.seconds.reduce((sum, one) => sum + one, 0) ?? 0, before = Number(job.streamSeconds) || 0, again = (job as any).pieces === 'again';
        if (pieces?.info) { job.streamSeconds = seconds; (job as any).roughly = pieces.rounded.some(Boolean) || undefined; writeInfo(pieces.info); }
        else {
          // It was cut short before, and nothing here explains it: not adverts that are left out, not lengths in round numbers, and not a sound
          // that simply ends before the picture. The same run would end the same way.
          if (again && !(pieces && ((pieces.rounded[0] && !(job as any).roughly) || (seconds > 0 && seconds < before * 0.95) || (job as any).quiet))) throw new CodedError('failed', text('job-cut-short'));
          if (pieces) { job.streamSeconds = seconds; (job as any).roughly = pieces.rounded[0] || undefined; (job as any).whole = true; }
          pieces = undefined; (job as any).pieces = undefined;
        }
      }
      // FFmpeg records, and takes a list for one only by the ending of its address or the type the server gives it. The page's player asked for neither.
      const heard = job.live && (kept?.hls || (recorded && [recorded.formats ?? recorded].flat().every((format: any) => /^m3u8/.test(format?.protocol ?? '')))) ? ['--downloader-args', 'ffmpeg_i:-f hls'] : [];
      // FFmpeg would record with the cookies on its command line. A plain stream that turns out to be live is not begun but told of (101).
      const unseen = context?.cookies && !relay && !job.live && !infoFile ? ['--break-match-filters', '!is_live', '--break-match-filters', 'extractor_key!=Generic'] : [];
      normalRun = !infoFile;
      await this.execute(job.jobId, 'yt-dlp', downloadArgs([...this.baseArgs(), ...heard, ...unseen], own, work, context, infoFile, pieces && { files: pieces.files }), line => {
        if (line.startsWith('FILE:')) source = line.slice(5).trim();
        if (line.startsWith('META:')) { if (applyMeta(job, line.slice(5))) this.pump(); this.changed(); }
        if (!line.startsWith('MK:') || job.live) return;
        try {
          const progress = JSON.parse(line.slice(3));
          const total = progress.total_bytes || progress.total_bytes_estimate;
          job.progress = total ? Math.min(100, (progress.downloaded_bytes || 0) / total * 100) : 0;
          // Of a stitched film: how far it is through all its pieces.
          const [, one, at] = pieces ? /.*\b(\d+)-s(\d+)\./.exec(String(progress.filename)) ?? [] : [];
          if (pieces && at) job.progress = (pieces.seconds.slice(0, Number(at)).reduce((sum, seconds) => sum + seconds, 0) + pieces.seconds[Number(at)] * (Number(one) + job.progress / 100) / pieces.files[Number(at)]) / (job.streamSeconds || 1) * 100;
          job.speed = progress.speed ? `${(progress.speed / 1048576).toFixed(1)} MB/s` : undefined;
          job.eta = progress.eta ? `${Math.ceil(progress.eta)}s left` : undefined;
          job.speedBps = progress.speed > 0 ? Math.round(progress.speed) : undefined;
          job.etaSeconds = progress.eta > 0 ? Math.ceil(progress.eta) : undefined;
          this.changed(false);
        } catch { /* Non-progress diagnostic line. */ }
      }, 0, lease, job.live ? undefined : {ms: this.options.downloadStallMs ?? 300000, message: text('job-download-stalled'), progress: line => {
        if (!line.startsWith('MK:')) return true;
        try { const bytes = JSON.parse(line.slice(3)).downloaded_bytes; if (bytes !== lastBytes) { lastBytes = bytes; return true; } } catch { /* Not a progress line. */ }
        return false;
      }});
    } catch (error) {
      if (relay && error instanceof Error) error.message = relay.real(error.message);
      failure = error;
      if (!job.live && context?.cookies && (error as any)?.exit === 101) { this.check(job); job.live = true; again = true; }
      thrown = !job.live || job.status === 'cancelled';
    } finally { lease?.dispose(); relay?.close(); unwatch(); }
    if (again) { this.changed(); this.pump(); return await this.download(job, work); }
    // Second guard: a normal run names merge parts with the page's extension, which yt-dlp's guard never checks. Whatever way the run
    // ended (done, failed, paused, cancelled), such a file is deleted, and the job fails with the odd-file sentence (yt-dlp's own refusal
    // keeps its safe retry).
    if (normalRun && this.removeOddFiles(work) && !job.live && !(thrown && ODD_REFUSAL.test(String(failure)))) { this.check(job); throw new CodedError('failed', text('error-odd-file')); }
    if (thrown) throw failure;
    this.check(job);
    if (pieces) {
      const files = this.pieceFiles(work);
      if (files.length !== pieces.seconds.length) throw new CodedError('failed', text('job-cut-short'));
      this.toJoin.set(job.jobId, { files, least: pieces.seconds.map((seconds, at) => leastOf(seconds, pieces!.rounded[at])) });
      return files[0];
    }
    if (job.live && !(source && fs.existsSync(source))) {
      source = this.largestMedia(work)?.file || '';
      if (!source) throw this.stopping.has(job.jobId) || this.closing || !failure ? new CodedError('failed', text('job-nothing-recorded')) : failure;
    }
    if (!source || !fs.existsSync(source) || path.dirname(path.resolve(source)) !== path.resolve(work) || (!job.live && !/^source\.[A-Za-z0-9_-]{1,40}(?:\.part)?$/.test(path.basename(source)))) throw new Error(text('job-no-complete-file'));
    return source;
  }
  /** Is the saved file clearly shorter than the stream itself said it is? A length that only the site's page claims is no measure: a
   *  preview is short on purpose, and a page may simply be wrong. */
  private cutShort(job: Job, seconds: number): boolean {
    return !job.live && Number(job.streamSeconds) > 0 && seconds < leastOf(Number(job.streamSeconds), (job as any).roughly);
  }
  /** A film's pieces: an info file with every one of them, a list of its own each, or how long the film is when it is in one piece.
   *  Undefined when nobody can tell. The chosen quality's list is read once, here: a server that puts adverts in may cut the film another
   *  way for each visit. */
  private async pieceInfo(job: Job, work: string, kept: KeptItem | undefined, context: RequestContext | undefined, relay: SessionRelay, lease?: AuthLease): Promise<Cut | undefined> {
    const chosen = qualityArgs(job.format, job.quality), file = path.join(work, 'choice.json');
    const allowPrivate = Boolean(this.options.allowPrivateTargets) || isPrivateTarget(job.url);
    const headers = { ...(context?.referer ? { Referer: context.referer } : {}), ...(context?.origin ? { Origin: context.origin } : {}), ...(context?.userAgent ? { 'User-Agent': context.userAgent } : {}) };
    const load = async (info: any) => { fs.writeFileSync(file, JSON.stringify(info), { mode: 0o600 }); return this.execute(job.jobId, 'yt-dlp', [...this.baseArgs(), ...chosen, '--skip-download', '--dump-single-json', '--load-info-json', file], undefined, 90000, lease); };
    const choose = async (known: any): Promise<any[]> => {
      const raw = JSON.parse(relay.real(known ? await load(known) : await this.execute(job.jobId, 'yt-dlp', infoArgs([...this.baseArgs(), ...chosen], { ...job, url: relay.at(job.url) }, context), undefined, 90000, lease)));
      this.check(job);
      const formats: any[] = Array.isArray(raw.requested_formats) ? raw.requested_formats : [raw];
      if ((job as any).readerFound && !this.options.allowPrivateTargets) await this.readerFormats(formats);
      return formats;
    };
    const listed = async (url: string) => { const list = await relay.list(url, { 'user-agent': 'Mozilla/5.0', ...headers }, undefined, true); this.check(job); if (list?.locked) throw new CodedError('protected', text('error-drm')); return list; };
    const words = new Map<string, string>(), stand = (index: number, piece: number) => `data:${index}-${piece}`;
    /** The formats of every piece, the first piece first. */
    let pieces: any[][] = [], texts: string[] = [], seconds: number[] = [], rounded: boolean[] = [], about: unknown;
    const cutUp = async (formats: any[]): Promise<boolean> => {
      if (formats.every(format => /^m3u8/.test(String(format.protocol)))) {
        const lists: Piece[][] = [];
        for (const format of formats) {
          const list = format.hls_media_playlist_data ? { text: format.hls_media_playlist_data, master: false, live: false } : await listed(format.url);
          if (!list || list.master || list.live) return false;
          lists.push(splitPieces(list.text));
        }
        const [first] = lists;
        if (!first.length || first.length > MAX_PIECES || lists.some(one => one.length !== first.length || one.some((piece, at) => Math.abs(piece.seconds - first[at].seconds) > 3 + first[at].seconds * 0.1))) return false;
        lists.forEach((one, index) => one.forEach(({ text }, piece) => words.set(stand(index, piece), text)));
        seconds = first.map(piece => piece.seconds); rounded = first.map((_, at) => lists.some(one => roundedLengths(one[at].text)));
        pieces = first.map((_, at) => formats.map(format => ({ ...format, protocol: 'm3u8_native' })).map((format, index) => ({ ...format, url: stand(index, at) })));
        texts = lists.flatMap(one => one.map(({ text }) => text)); about = formats.map(({ height, tbr }) => [height, tbr]);
        return true;
      }
      if (!formats.some(format => format.protocol === 'http_dash_segments')) return false;
      const list = kept?.words ? { text: kept.words, kind: 'dash', live: false } : await listed(job.url);
      if (list?.kind !== 'dash' || list.live) return false;
      const periods = splitPieces(list.text);
      if (!periods.length || periods.length > MAX_PERIODS) return false;
      seconds = periods.map(period => period.seconds); rounded = periods.map(() => false); pieces = periods.map(() => formats);
      if (periods.length === 1) return true;
      // yt-dlp reads every period as a film of its own, and chooses its quality.
      const answers = (await load(periods.map(({ text }) => ({ _type: 'url', url: wordsLink({ kind: 'dash', text }) })))).split('\n').filter(line => line.trim()).map(line => JSON.parse(line));
      this.check(job);
      if (answers.length !== periods.length) return false;
      pieces = answers.map(answer => Array.isArray(answer.requested_formats) ? answer.requested_formats : [answer]);
      const length = (format: any) => (format.fragments ?? []).reduce((sum: number, one: any) => sum + (Number(one.duration) || 0), 0);
      seconds = pieces.map((formats, at) => seconds[at] || length(formats[0]));
      texts = periods.map(({ text }) => text); about = pieces.map(formats => formats.map(({ height, tbr }) => [height, tbr]));
      return true;
    };
    for (const known of kept?.info ? kept.only ? [kept.info] : [kept.info, undefined] : [undefined]) {
      try { if (!await cutUp(await choose(known))) return undefined; break; }
      catch (error) {
        this.check(job);
        if (error instanceof CodedError || namesRobotCheck(error)) throw error;
        // A server that is out of breath is asked again later. One that refuses the addresses of the check may give out new ones.
        if (!/HTTP Error 4(?!08|29)/.test(String(error))) { if (/HTTP Error/.test(String(error))) throw error; return undefined; }
        if (!known || kept?.only) return undefined;
      }
    }
    const files = pieces.map(formats => formats.length), count = files.reduce((sum, one) => sum + one, 0);
    if (pieces.length === 1) return { files, seconds, rounded };
    const info = keptInfo([{ raw: { formats: pieces.flatMap((formats, piece) => formats.map((format, index) => ({ ...format, format_id: `${index}-s${piece}` }))) }, headers }], { allowPrivate, lists: words, title: job.title, duration: job.duration, room: count });
    if (info?.formats.length !== count) return undefined;
    // What an earlier run left counts only when the film is still cut the same way.
    const cut = createHash('sha256').update(JSON.stringify([about, texts.map(text => text.replace(/\?[^\s"]*/g, ''))])).digest('hex'), note = path.join(work, 'cut.txt');
    if (!fs.existsSync(note) || fs.readFileSync(note, 'utf8') !== cut) for (const name of fs.readdirSync(work)) if (name.startsWith('source.')) fs.rmSync(path.join(work, name), { force: true });
    fs.writeFileSync(note, cut);
    return { info, files, seconds, rounded };
  }
  /** The saved pieces in their order. */
  private pieceFiles(work: string): string[] {
    const files = fs.readdirSync(work).map(name => ({ name, piece: /^source\.[\w+-]{1,90}-s(\d{1,4})\.(?:mp4|m4a|mkv|webm|ts)$/.exec(name)?.[1] })).filter(({ piece }) => piece !== undefined);
    return files.sort((a, b) => Number(a.piece) - Number(b.piece)).map(({ name }) => path.join(work, name));
  }
  /** Puts the pieces of a stitched film together again, brought to one shape when they differ. */
  private async joinPieces(job: Job, work: string, { files, least }: { files: string[]; least: number[] }): Promise<string> {
    const look = async (file: string) => JSON.parse(await this.execute(job.jobId, 'ffprobe', ['-v', 'error', '-protocol_whitelist', LOCAL_PROTOCOLS, '-show_data_hash', 'md5', '-show_streams', '-show_format', '-of', 'json', file], undefined, 30000));
    const make = (args: string[], target: string) => this.execute(job.jobId, 'ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-protocol_whitelist', LOCAL_PROTOCOLS, ...args, '-progress', 'pipe:1', '-nostats', target], () => {}, 0, undefined, { ms: this.options.convertStallMs ?? 120000, message: text('job-convert-stalled'), progress: line => line.startsWith('out_time_us='), end: line => line === 'progress=end' });
    const pieces: { file: string; probe: any }[] = [];
    for (const [index, file] of files.entries()) {
      const probe = await look(file);
      this.check(job);
      if (Number(probe.format?.duration) < least[index]) throw new CodedError('failed', text('job-cut-short'));
      pieces.push({ file, probe });
    }
    if (new Set(pieces.map(({ probe }) => pieceShape(probe))).size > 1) {
      // The longest piece is the film: the others take its size.
      const film = [...pieces].sort((a, b) => Number(b.probe.format?.duration) - Number(a.probe.format?.duration))[0].probe.streams;
      const picture = film.find((stream: any) => stream.codec_type === 'video'), sound = film.some((stream: any) => stream.codec_type === 'audio');
      const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);
      const scale = picture && job.quality > 0 && job.format === 'mp4' ? Math.min(1, job.quality / Math.min(picture.width, picture.height)) : 1;
      const size = picture ? `${even(picture.width * scale)}:${even(picture.height * scale)}` : '';
      for (const [index, piece] of pieces.entries()) {
        const target = path.join(work, `even-${index}.mkv`), streams = piece.probe.streams, seconds = String(Number(piece.probe.format?.duration) || 1);
        const seen = streams.some((stream: any) => stream.codec_type === 'video'), heard = streams.some((stream: any) => stream.codec_type === 'audio');
        await make(['-i', piece.file,
          ...(picture && !seen ? ['-f', 'lavfi', '-t', seconds, '-i', `color=black:s=${size.replace(':', 'x')}:r=25`] : []), ...(sound && !heard ? ['-f', 'lavfi', '-t', seconds, '-i', 'anullsrc=r=48000:cl=stereo'] : []),
          ...(picture ? ['-map', seen ? '0:v:0' : '1:v:0', '-c:v', 'libx264', '-preset', 'fast', '-crf', '20', '-pix_fmt', 'yuv420p', '-vf', `scale=${size}:force_original_aspect_ratio=decrease,pad=${size}:(ow-iw)/2:(oh-ih)/2,setsar=1`] : []),
          ...(sound ? ['-map', heard ? '0:a:0' : `${picture && !seen ? 2 : 1}:a:0`, '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2'] : [])], target);
        piece.file = target;
        job.progress = Math.min(99, (index + 1) / pieces.length * 100); this.changed(false);
        this.check(job);
      }
    }
    const names = path.join(work, 'pieces.txt'), joined = path.join(work, 'joined.mkv');
    // Names of our own making, next to the list: nothing in it comes from outside.
    fs.writeFileSync(names, `ffconcat version 1.0\n${pieces.map(({ file }) => `file '${path.basename(file)}'`).join('\n')}\n`);
    await make(['-f', 'concat', '-safe', '0', '-i', names, '-map', '0', '-c', 'copy'], joined);
    return joined;
  }
  private async convert(job: Job, work: string, source: string) {
    job.status = 'waiting'; job.progress = 0; job.speed = undefined; job.eta = undefined; job.speedBps = undefined; job.etaSeconds = undefined; this.changed();
    while (this.converting) { await new Promise(resolve => setTimeout(resolve, 150)); this.check(job); }
    this.converting = true;
    try {
      this.check(job);
      job.status = 'converting'; this.changed();
      const unreadable = () => new CodedError('failed', text('job-recording-unreadable'));
      const cut = this.toJoin.get(job.jobId);
      this.toJoin.delete(job.jobId);
      if (cut) source = await this.joinPieces(job, work, cut);
      let probe: any;
      try { probe = JSON.parse(await this.execute(job.jobId, 'ffprobe', ['-v', 'error', '-protocol_whitelist', LOCAL_PROTOCOLS, '-show_streams', '-show_format', '-of', 'json', source], undefined, 30000)); }
      catch (error) { this.check(job); throw job.live ? unreadable() : error; }
      this.check(job);
      const streams: any[] = probe.streams || [];
      const duration = Number(probe.format?.duration) || job.duration || 0;
      const audio = streams.find((s: any) => s.codec_type === 'audio');
      const video = streams.find((s: any) => s.codec_type === 'video' && !s.disposition?.attached_pic);
      if (job.live && !video && audio && job.format !== 'mp3') {
        job.format = 'mp3'; job.quality = [128,192,256,320].includes(job.quality) ? job.quality : 192;
        fs.writeFileSync(path.join(work, 'owner.json'), JSON.stringify({jobId:job.jobId,url:job.url,format:job.format,quality:job.quality}));
      }
      if (this.cutShort(job, Number(probe.format?.duration))) throw new CodedError('failed', text('job-cut-short'));
      // A picture without its sound from some place on (or a sound without its picture): the advert's track was taken for the film's. Whether
      // it is that, or a film that ends in silence, the list tells.
      const lasts = (stream: any) => Number(stream.duration) || (stream.tags?.DURATION ?? '').split(':').reduce((sum: number, part: string) => sum * 60 + Number(part), 0);
      if (!cut && !(job as any).whole && video && audio && [video, audio].some(stream => lasts(stream) > 0 && this.cutShort(job, lasts(stream)))) { (job as any).quiet = true; throw new CodedError('failed', text('job-cut-short')); }
      if (job.format === 'mp3' && !audio) throw job.live ? unreadable() : new Error(text('job-no-audio'));
      if (job.format === 'mp4' && !video) throw job.live ? unreadable() : new Error(text('job-no-video'));
      const target = path.join(work, `complete.${job.format}`);
      let lastTime = '';
      // Only an incomplete conversion in this owned scratch directory is replaced.
      if (fs.existsSync(target)) fs.unlinkSync(target);
      const resize = job.format === 'mp4' ? resizeFilter(job.quality, video.width, video.height) : '';
      const copyVideo = video?.codec_name === 'h264' && video.pix_fmt === 'yuv420p' && !resize;
      const filter = `${resize ? `${resize},` : ''}pad=ceil(iw/2)*2:ceil(ih/2)*2`;
      const codec = job.format === 'mp3' ? ['-map','0:a:0','-vn','-c:a','libmp3lame','-b:a',`${job.quality}k`] : ['-map','0:v:0','-map','0:a:0?', '-c:v', copyVideo ? 'copy' : 'libx264', ...(copyVideo ? [] : ['-preset','fast','-crf','20','-pix_fmt','yuv420p','-vf',filter]), '-c:a', audio?.codec_name === 'aac' ? 'copy' : 'aac', '-movflags','+faststart'];
      await this.execute(job.jobId, 'ffmpeg', ['-nostdin','-hide_banner','-loglevel','error','-n','-protocol_whitelist',LOCAL_PROTOCOLS,'-i',source,...codec,'-metadata',`title=${job.title}`,'-progress','pipe:1','-nostats',target], line => {
        if (line.startsWith('out_time_us=') && duration) { job.progress = Math.min(99, Number(line.slice(12)) / (duration * 10000)); this.changed(false); }
      }, 0, undefined, {ms: this.options.convertStallMs ?? 120000, message: text('job-convert-stalled'), end: line => line === 'progress=end', progress: line => {
        if (!line.startsWith('out_time_us=') || line === lastTime) return false;
        lastTime = line; return true;
      }});
      this.check(job);
      const completed = JSON.parse(await this.execute(job.jobId, 'ffprobe', ['-v','error','-protocol_whitelist',LOCAL_PROTOCOLS,'-show_streams','-show_format','-of','json',target], undefined, 30000));
      this.check(job);
      if (!(Number(completed.format?.duration) > 0) || fs.statSync(target).size < 100) throw new Error(text('job-output-invalid'));
      if (job.format === 'mp3' && !completed.streams.some((s: any) => s.codec_name === 'mp3')) throw new Error(text('job-output-not-mp3'));
      if (job.format === 'mp4' && !completed.streams.some((s: any) => s.codec_name === 'h264')) throw new Error(text('job-output-not-mp4'));
      const size = fs.statSync(target).size;
      // The commit point: from here the job ends Done or Error, and Pause and Cancel are refused (job-saving).
      this.saving.add(job.jobId);
      job.file = await placeFile(target, job.directory, safeName(job.title), job.format);
      job.bytes = size;
    } finally { this.converting = false; }
  }
  private keptCanHelp(job: Job, message: string): boolean {
    const kept = job.ref ? this.kept.get(job.ref) : undefined;
    return !job.live && Boolean(kept?.info) && !kept!.only && !(job as any).fromKept && !namesRobotCheck(message) && /\bHTTP Error 4(?!08|29)\d\d\b|Unsupported URL|No video formats found|Requested format is not available/i.test(message);
  }
  /** Keeps the work folder only when partial media is really in it; otherwise removes it and offers Retry, not Resume. */
  private settleWork(job: Job) {
    // A failed safe-rewrite job leaves nothing behind; pause, reconnect and quit keep the partial (each run re-reads a fresh address).
    if ((job as any).unsafeExt && !job.live && job.status === 'error') { this.removeWork(job); job.resumable = false; return; }
    try { const work = this.ownedWork(job); if (work && this.largestMedia(work)) { job.resumable = true; return; } }
    catch { return; /* Ownership cannot be verified: touch nothing. */ }
    this.removeWork(job); job.resumable = false;
  }
  /** Asks the updater once per id whether a newer engine is now installed. */
  private async askOutdated(id: string): Promise<boolean> {
    if (!this.options.outdated || this.outdatedAsked.has(id)) return false;
    this.outdatedAsked.add(id);
    let newer = false;
    try { newer = (await this.options.outdated(id)) === true; } catch { /* No answer is no update. */ }
    this.updaterSaid.set(id, newer);
    return newer;
  }
  /** Runs a yt-dlp read; when it fails like an outdated engine and a newer one arrives, runs it one more time. */
  private async withOutdated<T>(id: string, attempt: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) throw new Error('Cancelled');
    try { return await attempt(); }
    catch (error) {
      if (this.closing || signal?.aborted || !isOutdatedError(String(error)) || !await untilAborted(this.askOutdated(id), signal)) throw error;
      if (signal?.aborted) throw new Error('Cancelled');
      return await attempt();
    }
  }
  /** The format addresses of a reader find's info.json that a tool may open: refused ones are dropped; a lookup that fails is the
   *  retryable EAI_AGAIN error; none left is private-not-downloaded. One lookup per host. */
  private async readerFormats(formats: any[]): Promise<any[]> {
    const lookup = this.options.lookup ?? defaultLookup;
    const answers = new Map<string, ReturnType<LookupAll>>();
    const once: LookupAll = host => { let answer = answers.get(host); if (!answer) answers.set(host, answer = lookup(host)); return answer; };
    const verdicts = await Promise.all(formats.map(format => toolTargetVerdict(format.url, once)));
    const unknown = formats.find((_, index) => verdicts[index] === 'unknown');
    if (unknown) { let host = ''; try { host = new URL(unknown.url).hostname; } catch { /* refused above */ } throw new Error(`getaddrinfo EAI_AGAIN ${host}`); }
    const kept = formats.filter((_, index) => verdicts[index] === 'public');
    if (!kept.length) throw new CodedError('failed', text('private-not-downloaded'));
    return kept;
  }
  private async run(job: Job) {
    try {
      job.status = 'downloading'; this.changed();
      fs.mkdirSync(job.directory, { recursive: true });
      let work = this.ownedWork(job);
      if (!work) { work = this.workPath(job); fs.mkdirSync(work); fs.writeFileSync(path.join(work, 'owner.json'), JSON.stringify({jobId:job.jobId,url:job.url,format:job.format,quality:job.quality})); }
      this.changed();
      // A recording never runs twice: yt-dlp hands ffmpeg -y, so a re-run would overwrite the capture.
      const captured = job.live ? this.largestMedia(work)?.file : undefined;
      await this.convert(job, work, captured || await this.download(job, work));
      job.status = 'done'; job.progress = 100; job.error = undefined; job.detail = undefined;
    } catch (error) {
      if (this.closing && !job.live) { job.status = 'interrupted'; job.error = interruptedText; }
      else if (!['cancelled','paused'].includes(job.status)) {
        const message = String(error);
        // yt-dlp refused the extension of the format it picked (its CVE-2024-38519 guard, never switched off): its text says "please report
        // this issue", which is no sign of an outdated engine, so it goes straight to the safe rewrite.
        const transient = /timed? out|timeout|connection|network|ENOTFOUND|ECONN|EAI_AGAIN|HTTP Error (?:50[0234]|408|429)|bytes read|IncompleteRead|RemoteDisconnected|name resolution|getaddrinfo|Errno 11001/i;
        // A permanent answer (any 4xx but 408 and 429) is never retried, whatever else the text says.
        const permanent = /HTTP Error (?!408\b|429\b)4\d\d|\b403\b|\b404\b|Forbidden|Unsupported|sign in|login|cookies|permission|ENOSPC/i;
        const oddExt = !job.live && !(job as any).unsafeExt && ODD_REFUSAL.test(message);
        const newer = !job.live && !oddExt && isOutdatedError(message) && await this.askOutdated(job.jobId);
        // The engine update can take a while: a Pause, Cancel or Quit that came meanwhile wins over every retry below.
        if (['cancelled','paused'].includes(job.status)) { /* The person's choice stands. */ }
        else if (this.closing && !job.live) { job.status = 'interrupted'; job.error = interruptedText; }
        else if (newer && !this.closing) {
          // A newer engine is in place: run this job once more by itself.
          job.status = 'queued'; job.error = undefined; job.detail = undefined;
        } else if (oddExt) {
          // Every job tries yt-dlp's normal download first; only this refusal sends it once more through the safe rewrite.
          (job as any).unsafeExt = true; job.status = 'queued'; job.error = undefined; job.detail = undefined;
        } else if (this.keptCanHelp(job, message)) {
          // The address was good for the player only (used up, expired, refused to anyone else): once more from what the check read.
          (job as any).fromKept = true; this.removeWork(job);
          job.status = 'queued'; job.error = undefined; job.detail = undefined;
        } else if (!job.live && !(job as any).pieces && !(job as any).whole && (message.includes(text('job-cut-short')) || /Initialization fragment found after media fragments/i.test(message))) {
          // Adverts put into the stream made the tool stop at the first one: once more, piece by piece.
          // What is there is kept: a film that turns out to be whole is not fetched twice.
          (job as any).pieces = 'again';
          if (!message.includes(text('job-cut-short'))) this.removeWork(job);
          job.status = 'queued'; job.error = undefined; job.detail = undefined;
        } else if (!job.live && (job as any).pieces === true && !transient.test(message) && !permanent.test(message) && !message.includes(text('job-download-stalled'))) {
          // The pieces do not come out right by themselves: once more the ordinary way, in one go.
          (job as any).pieces = undefined; (job as any).roughly = undefined; (job as any).whole = true; this.removeWork(job);
          job.status = 'queued'; job.error = undefined; job.detail = undefined;
        } else if (!job.live && !job.fromBrowser && !this.contexts.get(job.jobId)?.cookies && ((!job.impersonate && needsImpersonation(message)) || (!(job as any).chunked && refusedWith403(message) && !namesRobotCheck(message)))) {
          // The site refused the download itself: once more, the way a browser asks, and in 10 MB pieces after a 403 (some servers only allow ranged requests). The bridge's own downloads are left as they were.
          if (!job.impersonate && needsImpersonation(message)) job.impersonate = true;
          if (refusedWith403(message)) (job as any).chunked = true;
          job.status = 'queued'; job.error = undefined; job.detail = undefined;
        } else {
          const temporary = !job.live && !(error instanceof CodedError) && transient.test(message) && !permanent.test(message);
          job.retryCount = (job.retryCount || 0) + 1;
          if (temporary && job.retryCount <= 5) {
            job.status = 'reconnecting';
            const delay = Math.min((this.options.retryDelayMs ?? 15000) * 2 ** (job.retryCount - 1), 120000);
            job.retryAt = Date.now() + delay;
            job.error = text('job-reconnecting');
            this.retryTimers.set(job.jobId, setTimeout(() => {
              this.retryTimers.delete(job.jobId);
              if (job.status === 'reconnecting' && !this.closing) { job.status = 'queued'; job.retryAt = undefined; this.changed(); this.pump(); }
            }, delay));
          } else { job.status = 'error'; job.code = classifyError(error).code; job.error = error instanceof CodedError ? error.message : friendlyError(message, {impersonated: Boolean(job.impersonate), noUpdate: this.noUpdate(job.jobId), notTyped: Boolean((job as any).streamed || job.fromBrowser)}); job.detail = errorDetail(error); }
        }
      }
    } finally {
      this.stopping.delete(job.jobId); this.saving.delete(job.jobId); this.toJoin.delete(job.jobId);
      job.speed = undefined; job.eta = undefined; job.speedBps = undefined; job.etaSeconds = undefined;
      if (job.status === 'done' || job.status === 'cancelled') { this.contexts.delete(job.jobId); this.outdatedAsked.delete(job.jobId); this.updaterSaid.delete(job.jobId); this.removeWork(job); }
      else if (job.status !== 'queued') {
        if (job.live && job.status === 'error' && !this.capture(job)) this.contexts.delete(job.jobId);
        this.settleWork(job);
      }
      this.changed();
      if (job.status === 'done' || job.status === 'error') this.emit('finished', this.view(job));
    }
  }
  async close() {
    this.closing = true;
    for (const timer of this.retryTimers.values()) clearTimeout(timer);
    this.retryTimers.clear();
    // A job that never started stays queued, so it runs on the next start.
    for (const job of this.jobs) if (job.status === 'reconnecting' || (job.status === 'queued' && job.resumable)) job.status = 'interrupted';
    for (const resolve of this.inspectWaiters.splice(0)) resolve();
    const killChildren = () => {
      for (const id of this.children.keys()) {
        const job = this.jobs.find(j => j.jobId === id);
        // Quit ends a recording like Stop does, and a convert already under way must finish.
        if (job?.live && job.status === 'downloading') this.stopping.add(id);
        if (!(job?.live && ['waiting','converting'].includes(job.status))) this.kill(id);
      }
    };
    killChildren();
    // A tool that ignores the kill must not keep the app from quitting.
    let giveUp: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([Promise.allSettled([...this.active.values(), ...this.inflight]), new Promise<void>(resolve => { giveUp = setTimeout(resolve, this.options.closeTimeoutMs ?? 20000); })]);
    clearTimeout(giveUp);
    this.changed();
  }
}
