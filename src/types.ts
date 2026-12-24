export type Format = 'mp3' | 'mp4';
export type BridgeCode = 'needs-session' | 'check-again' | 'not-ready' | 'unsupported' | 'protected' | 'not-media' | 'failed';
export type Status = 'ready' | 'queued' | 'downloading' | 'waiting' | 'converting' | 'done' | 'error' | 'cancelled' | 'interrupted' | 'paused' | 'reconnecting';
export interface Media { id: string; url: string; title: string; thumbnail?: string; duration?: number; site: string; heights: number[]; sizes?: Record<string, number>; hasAudio: boolean; hasVideo: boolean; isLive?: boolean; playlistIndex?: number; /** Names what the app still remembers of a page's own player (memory only). */ ref?: string; }
export interface Job extends Media { jobId: string; format: Format; quality: number; status: Status; progress: number; speed?: string; eta?: string; speedBps?: number; etaSeconds?: number; error?: string; detail?: string; file?: string; directory: string; createdAt: string; resumable?: boolean; retryCount?: number; retryAt?: number; /** 'stop-failed': the tool could not be stopped; error then holds the job-stop-failed sentence. */ code?: BridgeCode | 'stop-failed'; live?: boolean; elapsed?: number; bytes?: number; fromBrowser?: boolean; hasContext?: boolean; hadCookies?: boolean; impersonate?: boolean; /** How long the stream itself says it is; a page's word does not count. */ streamSeconds?: number; }
export interface Snapshot { jobs: Job[]; directory: string; startupError?: string; }
export interface DesktopAPI {
  inspect(url: string): Promise<Media[]>;
  enqueue(items: {media: Media; format: Format; quality: number}[]): Promise<void>;
  cancel(id: string): Promise<void>;
  removeJob(id: string): Promise<void>;
  pause(id: string): Promise<void>;
  stop(id: string): Promise<void>;
  preview(id: string): Promise<string>;
  authStatus(): Promise<AuthStatus>;
  setBrowser(browser: string): Promise<AuthStatus>;
  importCookies(): Promise<AuthStatus>;
  disconnect(): Promise<AuthStatus>;
  signIn(site: string): Promise<void>;
  retry(id: string): Promise<void>;
  snapshot(): Promise<Snapshot>;
  chooseFolder(): Promise<string | null>;
  reveal(id?: string): Promise<void>;
  clearHistory(): Promise<void>;
  onChange(callback: (data: Snapshot) => void): () => void;
  browserStatus(): Promise<BrowserStatus>;
  /** Kept for today's window; the same call as setOpenAtLogin. */
  setStartWithWindows(on: boolean): Promise<BrowserStatus>;
  setOpenAtLogin(on: boolean): Promise<BrowserStatus>;
  /** Like inspect, but a failure comes back as data with the tool's raw text in `detail`. */
  check(url: string, key?: string): Promise<CheckResult>;
  /** The row for this check was removed: a page reader still running for it stops. */
  cancelCheck(key: string): Promise<void>;
  /** The check for `key` moved on to reading the page itself (can take up to 20 seconds). */
  onCheckStatus(callback: (data: CheckStatus) => void): () => void;
  appInfo(): Promise<AppInfo>;
  readClipboard(): Promise<string>;
  /** Puts text on the clipboard (Details, an extensions address the main process has no name for). */
  copyText(text: string): Promise<void>;
  /** Fire from dragstart: the main process starts dragging the extension folder. */
  startExtensionDrag(): void;
  revealExtension(): Promise<void>;
  copyForBrowser(what: CopyTarget): Promise<void>;
  onBrowserChange(callback: (data: BrowserStatus) => void): () => void;
  settings(): Promise<Settings>;
  setSettings(patch: Partial<Settings>): Promise<Settings>;
  onSettingsChange(callback: (data: Settings) => void): () => void;
  engineStatus(): Promise<EngineStatus>;
  checkEngine(): Promise<EngineStatus>;
  onEngineChange(callback: (data: EngineStatus) => void): () => void;
  resumeAll(): Promise<void>;
  recheckTools(): Promise<Snapshot>;
}
declare global { interface Window { desktop: DesktopAPI; } }

export type CopyTarget = 'chrome' | 'edge' | 'folder';
/** `startWithWindows` is the old name of `openAtLogin` and goes when the window stops using it. */
export interface BrowserStatus { chrome: boolean; edge: boolean; others: boolean; openAtLogin: boolean; loginBlocked?: string; startWithWindows: boolean; extensionPath: string; bridgeRunning: boolean; }
export interface AppInfo { version: string; platform: 'win' | 'mac'; arch: string; extensionVersion: string; }
export type CheckResult = { ok: true; media: Media[] } | { ok: false; error: string; code?: BridgeCode; detail?: string };
export interface CheckStatus { key: string; stage: 'reading-page'; }
export interface WindowBounds { x: number; y: number; width: number; height: number; }
export interface Settings { language: 'en' | 'ar'; afterPaste: 'ask' | 'auto'; engineAutoUpdate: boolean; setupDismissed: boolean; closeHintShown: boolean; windowBounds?: WindowBounds; }
export interface EngineStatus { version: string; bundled: string; updated: boolean; checking: boolean; lastCheck?: string; error?: string; }
export interface AuthStatus { mode: 'none' | 'browser' | 'cookies'; browser?: string; label: string; browsers: string[]; }
