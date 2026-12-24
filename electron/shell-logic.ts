import { isPrivateTarget, isDrmHost } from './media';
import type { BridgeCode, Job } from '../src/types';
import type { Platform, StringKey } from './strings';

/** The two platforms the app is built for. Anything that is not Windows takes the macOS branch, as the rest of the app does. */
export const platformOf = (nodePlatform: string): Platform => nodePlatform === 'win32' ? 'win' : 'mac';

/** The first packaged run (no stored answer, and the file was not merely unreadable) turns start at login on. */
export const firstRunLogin = (input: { registers: boolean; choice: boolean | undefined; wasCorrupt: boolean }) => input.registers && input.choice === undefined && !input.wasCorrupt;

/**
 * What the Browser panel and the tray show for start at login.
 * `osEnabled` is the system's own answer (Windows: `executableWillLaunchAtLogin`; macOS: the agent file exists); only read when `registers`.
 * `blocked` names the sentence to show when the person's own choice is on but the system does not honour it.
 */
export function loginView(input: { platform: Platform; registers: boolean; choice: boolean | undefined; osEnabled: boolean; temporary: boolean }): { openAtLogin: boolean; blocked?: StringKey } {
  const { platform, registers, choice, osEnabled, temporary } = input;
  if (!registers) return { openAtLogin: choice !== false };
  if (platform === 'win') return osEnabled ? { openAtLogin: true } : { openAtLogin: false, blocked: choice === true ? 'login-blocked-win' : undefined };
  return osEnabled ? { openAtLogin: true } : { openAtLogin: false, blocked: choice === true && temporary ? 'login-move-first' : undefined };
}

/** One notification when a job ends: always for a job the browser started, otherwise only when the window is not in front. */
export const shouldNotify = (input: { status: Job['status']; fromBrowser?: boolean; windowFocused: boolean }) =>
  (input.status === 'done' || input.status === 'error') && (Boolean(input.fromBrowser) || !input.windowFocused);

/** Ask to move the app to /Applications: macOS, a packaged real run, not already there, not a login start, and not declined in this run. */
export const shouldOfferMove = (input: { platform: Platform; packaged: boolean; registers: boolean; inApplications: boolean; hidden: boolean; declined: boolean }) =>
  input.platform === 'mac' && input.packaged && input.registers && !input.inApplications && !input.hidden && !input.declined;

/** The first time the window closes while the app keeps running. Not while the app itself is quitting. */
export const closeHintDue = (input: { closeHintShown: boolean; quitting: boolean }) => !input.closeHintShown && !input.quitting;

export const CLIPBOARD_LIMIT = 20_000;
export const capClipboard = (text: string) => text.length > CLIPBOARD_LIMIT ? text.slice(0, CLIPBOARD_LIMIT) : text;

const CODES: BridgeCode[] = ['needs-session', 'check-again', 'not-ready', 'unsupported', 'protected', 'not-media', 'failed'];
export type CheckResult<M> = { ok: true; media: M[] } | { ok: false; error: string; code?: BridgeCode; detail?: string };
/** A failed check as data: the plain sentence, the engine's code, and the raw tool text for "Details". */
export function checkFailure(error: unknown): { ok: false; error: string; code?: BridgeCode; detail?: string } {
  const source = (error && typeof error === 'object' ? error : {}) as { message?: unknown; code?: unknown; detail?: unknown };
  const result: { ok: false; error: string; code?: BridgeCode; detail?: string } = { ok: false, error: typeof source.message === 'string' && source.message ? source.message : String(error) };
  if (typeof source.code === 'string' && (CODES as string[]).includes(source.code)) result.code = source.code as BridgeCode;
  if (typeof source.detail === 'string' && source.detail) result.detail = source.detail;
  return result;
}

// Sites yt-dlp has its own extractor for: a page there that yt-dlp cannot read is a real failure (private, removed, a login), and the page reader would only burn 20 seconds.
const MANAGED_SITES = ['youtube.com', 'youtu.be', 'youtube-nocookie.com', 'tiktok.com', 'x.com', 'twitter.com', 't.co', 'instagram.com', 'facebook.com', 'fb.watch', 'fb.com', 'reddit.com', 'redd.it', 'vimeo.com', 'twitch.tv', 'dailymotion.com', 'dai.ly', 'soundcloud.com', 'bilibili.com', 'b23.tv'];
const MEDIA_FILE = /\.(?:mp4|m4v|mov|webm|mkv|avi|flv|ts|m3u8|mpd|mp3|m4a|aac|ogg|oga|opus|wav|flac)$/i;
const onManagedSite = (host: string) => MANAGED_SITES.some(site => host === site || host.endsWith(`.${site}`));

/**
 * Whether a pasted link whose check failed with `code` goes to the in-app page reader (up to 20 seconds).
 * Only a public web page that yt-dlp could not read at all ('unsupported'): every other failure is final, and a
 * direct media file or a site with its own extractor has nothing a hidden page would add.
 * `allowPrivate` is the test instance's switch for fixture pages on this PC.
 */
export function shouldReadPage(input: { url: string; code?: string; allowPrivate?: boolean; playlist?: boolean }): boolean {
  // 'unsupported' is also the engine's playlist refusal: a site with its own extractor answered, and the user is told to paste one video.
  if (input.code !== 'unsupported' || input.playlist) return false;
  let url: URL;
  try { url = new URL(input.url); } catch { return false; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  if (!input.allowPrivate && isPrivateTarget(input.url)) return false;
  if (MEDIA_FILE.test(url.pathname)) return false;
  // A DRM service's page has nothing a hidden page could save: the answer is DRM, at once.
  if (isDrmHost(url.hostname)) return false;
  return !onManagedSite(url.hostname.toLowerCase().replace(/\.$/, ''));
}

interface GateRun<T> { promise: Promise<T>; controller: AbortController; keys: Set<string>; }
/**
 * The page reader's bookkeeping. A link being read has one run, shared by every row asking for it; a run is aborted
 * when its last asker leaves (the row was removed or cancelled) or the app closes.
 */
export class CheckGate {
  private runs = new Map<string, GateRun<unknown>>();
  run<T>(url: string, key: string, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const live = this.runs.get(url) as GateRun<T> | undefined;
    if (live) { live.keys.add(key); return live.promise; }
    const controller = new AbortController();
    const entry: GateRun<T> = { controller, keys: new Set([key]), promise: undefined as unknown as Promise<T> };
    entry.promise = work(controller.signal).finally(() => { if (this.runs.get(url) === entry) this.runs.delete(url); });
    this.runs.set(url, entry as GateRun<unknown>);
    return entry.promise;
  }
  /** A row gave up on its check. */
  leave(key: string) {
    for (const [url, entry] of [...this.runs]) {
      if (!entry.keys.delete(key) || entry.keys.size) continue;
      entry.controller.abort();
      this.runs.delete(url);
    }
  }
  abortAll() {
    for (const entry of this.runs.values()) entry.controller.abort();
    this.runs.clear();
  }
}

/**
 * Which pasted-link checks are open and which were cancelled. A cancel can arrive before its check does (a row removed
 * while it waits its turn): that is remembered, bounded, and used up by the next begin() with the same key.
 */
export class CheckLedger {
  private open = new Set<string>();
  private cancelledOpen = new Set<string>();
  private early = new Set<string>();
  /** False when the check was cancelled before it started: it must not run. */
  begin(id: string): boolean {
    if (this.early.delete(id)) return false;
    this.open.add(id);
    return true;
  }
  cancel(id: string) {
    if (this.open.has(id)) { this.cancelledOpen.add(id); return; }
    this.early.add(id);
    if (this.early.size > 200) this.early.delete(this.early.values().next().value as string);
  }
  cancelled(id: string): boolean { return this.cancelledOpen.has(id); }
  end(id: string) { this.open.delete(id); this.cancelledOpen.delete(id); }
  cancelAll() { for (const id of this.open) this.cancelledOpen.add(id); }
}
