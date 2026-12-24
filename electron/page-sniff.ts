/* The in-app page reader. Some pages show their video only after their own JavaScript has run. For a pasted link like
   that, this opens the page in a hidden, locked-down window, watches the media requests the page makes and hands
   them to the engine. The page is untrusted: no preload, no Node, a throw-away in-memory session, no cookies shared
   with anything, no permissions, no popups, no downloads, no private addresses. The pure rules are in sniff-rules.ts. */
import { app, BrowserWindow, session, type OnBeforeRedirectListenerDetails, type OnBeforeRequestListenerDetails, type CallbackResponse, type OnResponseStartedListenerDetails, type Session, type WebFrameMain } from 'electron';
import {
  chromeUserAgent, classifyResponse, connectedPrivate, dnsVerdict, dropUrls, embedPage, extractFromHtml, headerValue, liveBase, MAX_FINDS, MAX_FINDS_HARD, MAX_URL, rankCandidates, refererFor,
  requestVerdict, isAdHost, isAdUrl, responseBytes, runOwnsEvent, sameOrigin, type Candidate
} from './sniff-rules';

export interface SniffStream { url: string; referer: string; kind: 'media' | 'page' }
export interface SniffResult { streams: SniffStream[]; title?: string; userAgent: string }
export type SniffEvent = { kind: 'blocked' | 'popup-denied' | 'download-cancelled' | 'permission-denied' | 'ad-ignored' | 'hit' | 'play-attempt'; url?: string; detail?: string };
export interface SniffOptions {
  timeoutMs?: number;
  userAgent?: string;
  signal?: AbortSignal;
  /** Watches what the window refused and found. For tests and diagnostics. */
  onEvent?: (event: SniffEvent) => void;
  /** Test only: loopback origins a test server uses. Ignored unless MK_SNIFF_TEST=1 is set in the environment. */
  testAllowOrigins?: string[];
  /** Test only: host names the DNS pre-check treats as public (a test maps them to loopback to play a rebinding name). Ignored unless MK_SNIFF_TEST=1. */
  testPublicHosts?: string[];
}

const PARTITION = 'mk-sniff'; // no "persist:" prefix: the session lives in memory only
const DEFAULT_TIMEOUT_MS = 20_000;
const GRACE_AFTER_FIRST_HIT_MS = 1500;
const TICK_MS = 200;
const MAX_HTML = 3_000_000;
const MAX_REPLY = MAX_HTML + 100_000; // the page runs in the script's own world and can lie about its size: nothing bigger is parsed

const SCAN_SCRIPT = `(() => { try { return JSON.stringify({ title: document.title || '', html: document.documentElement.outerHTML.slice(0, ${MAX_HTML}) }); } catch (e) { return '{}'; } })()`;
// Muted, looping videos with no controls: a landing page's background, never the page's video (the extension's isDecorative).
const DECORATIVE_SCRIPT = `(() => { try { const urls = []; for (const element of document.querySelectorAll('video')) { if ((element.muted || element.volume === 0) && element.loop && !element.controls) { for (const value of [element.currentSrc, element.src]) if (value && urls.length < 50) urls.push(String(value).slice(0, 2000)); } } return JSON.stringify(urls); } catch (e) { return '[]'; } })()`;
const NUDGE_SCRIPT = `(() => { try { const v = document.querySelector('video,audio,[class*="player" i],iframe'); if (v && v.scrollIntoView) v.scrollIntoView({ block: 'center' }); else window.scrollBy(0, 400); return 'ok'; } catch (e) { return 'err'; } })()`;
// A muted play() on the media elements, then a click on the usual play buttons. Returns a short string only.
const PLAY_SCRIPT = `(() => { try {
  let videos = 0, clicked = '';
  for (const element of document.querySelectorAll('video,audio')) { element.muted = true; videos++; const result = element.play(); if (result && result.catch) result.catch(() => {}); }
  const selectors = ['.vjs-big-play-button', '.jw-icon-display', '.jw-display-icon-container', '.plyr__control--overlaid', '.ytp-large-play-button', '.bc-player-default_default .vjs-big-play-button',
    'button[aria-label*="play" i]', 'button[title*="play" i]', '[class*="play-button" i]', '[class*="PlayButton"]', '[class*="playBtn" i]', '[data-testid*="play" i]', '[class*="play-icon" i]'];
  for (const selector of selectors) { const element = document.querySelector(selector); if (element && element.getClientRects().length) { element.click(); clicked = selector; break; } }
  if (!clicked) { const element = document.querySelector('video'); if (element && element.paused && element.getClientRects().length) { element.click(); clicked = 'video'; } }
  return JSON.stringify({ videos, clicked });
} catch (e) { return '{}'; } })()`;

let queue: Promise<unknown> = Promise.resolve();
let appGuarded = false;

/** The one run the session's filters serve. Runs never overlap (see sniffPage), and with no run every request is cancelled. */
interface RunFilters {
  beforeRequest(details: OnBeforeRequestListenerDetails, callback: (response: CallbackResponse) => void): void;
  responseStarted(details: OnResponseStartedListenerDetails): void;
  beforeRedirect(details: OnBeforeRedirectListenerDetails): void;
}
let activeRun: RunFilters | null = null;
let filtersInstalled = false;
/** Installed once and never removed: a request in the gap between runs (a late subresource, a service worker the storage clear has
 *  not stopped yet) meets "cancel", never an unfiltered network. */
function installFilters(ses: Session) {
  if (filtersInstalled) return;
  filtersInstalled = true;
  ses.webRequest.onBeforeRequest((details, callback) => {
    const run = activeRun;
    if (!run) return callback({ cancel: true });
    try { run.beforeRequest(details, callback); } catch { callback({ cancel: true }); }
  });
  ses.webRequest.onResponseStarted(details => { try { activeRun?.responseStarted(details); } catch { /* a listener must not break the session */ } });
  ses.webRequest.onBeforeRedirect(details => { try { activeRun?.beforeRedirect(details); } catch { /* a listener must not break the session */ } });
}

/** The app never needs a client certificate: without a handler Electron hands the first one in the OS store to any server that asks. */
function refuseClientCertificates() {
  if (appGuarded) return;
  appGuarded = true;
  app.on('select-client-certificate', (event, _contents, _url, _list, callback) => { event.preventDefault(); callback(); });
}

/** Reads a page's media the way a browser would. Runs one page at a time; the rest wait their turn. */
export function sniffPage(pageUrl: string, options: SniffOptions = {}): Promise<SniffResult> {
  const run = queue.then(() => sniffOnce(pageUrl, options));
  queue = run.catch(() => undefined);
  return run;
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const within = <T>(promise: Promise<T>, ms: number): Promise<T | undefined> => Promise.race([promise.catch(() => undefined), sleep(ms).then(() => undefined)]);

function hardenSession(ses: Session, emit: (event: SniffEvent) => void) {
  ses.setPermissionRequestHandler((_contents, permission, callback) => { emit({ kind: 'permission-denied', detail: permission }); callback(false); });
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);
}

async function sniffOnce(pageUrl: string, options: SniffOptions): Promise<SniffResult> {
  const userAgent = options.userAgent || chromeUserAgent(process.platform, process.versions.chrome);
  const emit = (event: SniffEvent) => { try { options.onEvent?.(event); } catch { /* a listener must not break the sniff */ } };
  const testOrigins = process.env.MK_SNIFF_TEST === '1' ? options.testAllowOrigins : undefined;
  const testPublic = process.env.MK_SNIFF_TEST === '1' ? options.testPublicHosts : undefined;
  const entry = requestVerdict(pageUrl, { type: 'mainFrame', allowOrigins: testOrigins });
  if (!entry.allow) throw new Error(`The page reader only opens public http(s) pages (${entry.reason}).`);
  if (options.signal?.aborted) return { streams: [], userAgent };
  await app.whenReady();
  refuseClientCertificates();
  const ses = session.fromPartition(PARTITION);
  installFilters(ses);
  hardenSession(ses, emit);
  ses.setUserAgent(userAgent, 'en-US,en;q=0.9');

  const candidates: Candidate[] = [];
  let seq = 0;
  let firstHitAt = 0;
  let title: string | undefined;
  let pastCapEmbed = false;
  const t0 = Date.now();
  // Hosts whose connection went to a private address (DNS rebinding): nothing from them is kept and the run ends.
  const reboundHosts = new Set<string>();
  let rebound = false;
  const hostOf = (url: string) => { try { return new URL(url).hostname; } catch { return ''; } };
  const add = (url: string, referer: string, kind: 'media' | 'page', countsAsHit: boolean, declared = false) => {
    if (decorative.has(url.split('#')[0]) || reboundHosts.has(hostOf(url))) return;
    if (declared) { const same = candidates.find(item => item.url.split('#')[0] === url.split('#')[0]); if (same) same.declared = true; }
    if (candidates.some(item => item.url.split('#')[0] === url.split('#')[0])) { if (countsAsHit && !firstHitAt) firstHitAt = Date.now(); return; }
    // A hostile page can fire thousands of media requests: past MAX_FINDS only a declared find and the first embed still get in.
    if (candidates.length >= MAX_FINDS_HARD) return;
    if (candidates.length >= MAX_FINDS && !declared) { if (kind !== 'page' || pastCapEmbed) return; pastCapEmbed = true; }
    // The page's own address goes only as far as the rule allows: no fragment, only the origin elsewhere, nothing from https to http.
    candidates.push({ url, referer: refererFor(referer, url) ?? '', kind, seq: seq++, ...(declared ? { declared: true } : {}) });
    emit({ kind: 'hit', url, detail: `${kind} +${Date.now() - t0}ms` });
    if (countsAsHit && !firstHitAt) firstHitAt = Date.now();
  };
  const frameUrl = (details: { frame?: WebFrameMain | null; referrer?: string }): string => {
    let candidate = '';
    try { candidate = details.frame?.url || ''; } catch { /* the frame is gone */ }
    // A frame sets its own address (up to 2 MB): a longer one than MAX_URL is never the requester.
    if (!/^https?:/i.test(candidate) || candidate.length > MAX_URL) candidate = details.referrer || '';
    return liveBase(candidate, pageUrl);
  };

  // DNS answers per host, so a public name that points at a private address is refused too.
  // A lookup that fails or times out counts as refused ('unknown'), never as public.
  const dnsAnswers = new Map<string, Promise<'public' | 'private' | 'unknown'>>();
  const resolveVerdict = (host: string): Promise<'public' | 'private' | 'unknown'> => {
    if (/^[\d.]+$/.test(host) || host.includes(':')) return Promise.resolve('public'); // literal addresses were judged by requestVerdict
    if (testPublic?.includes(host)) return Promise.resolve('public');
    let known = dnsAnswers.get(host);
    if (!known) {
      known = within(ses.resolveHost(host), 4000).then(dnsVerdict);
      dnsAnswers.set(host, known);
    }
    return known;
  };
  // How the session reaches each origin: for a proxied request Chromium reports the proxy's address, not the site's, so only a
  // DIRECT one is judged by its connected address. Asked once per origin per run (scheme included: a rule can proxy http only).
  const proxyAnswers = new Map<string, string>();
  const proxyAsked = new Map<string, Promise<void>>();
  const originOf = (url: string) => { try { return new URL(url).origin; } catch { return ''; } };
  const learnProxy = (url: string): Promise<void> => {
    const origin = originOf(url);
    if (!origin || origin === 'null' || proxyAnswers.has(origin)) return Promise.resolve();
    let asked = proxyAsked.get(origin);
    if (!asked) {
      // No answer (an error, a slow PAC script) leaves the origin unknown: its connections are judged as direct (fail closed).
      asked = within(ses.resolveProxy(url), 4000).then(answer => { if (typeof answer === 'string') proxyAnswers.set(origin, answer); });
      proxyAsked.set(origin, asked);
    }
    return asked;
  };
  // The request ids this run let through: an event for any other request (one that outlived an earlier run) is not this run's.
  const allowed = new Set<number>();

  const win = new BrowserWindow({
    show: false, width: 1280, height: 720, skipTaskbar: true, focusable: false,
    webPreferences: {
      session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false, webSecurity: true,
      autoplayPolicy: 'no-user-gesture-required', backgroundThrottling: false, spellcheck: false, disableDialogs: true, allowRunningInsecureContent: false, experimentalFeatures: false
    }
  });
  const contents = win.webContents;
  let domReadyAt = 0;
  let loadFailed = false;
  let crashed = false;
  const decorative = new Set<string>();
  const onDownload = (event: Electron.Event, item: Electron.DownloadItem) => { event.preventDefault(); item.cancel(); emit({ kind: 'download-cancelled', url: item.getURL() }); };
  const onDomReady = () => { domReadyAt = Date.now(); };
  const onFail = (_event: Electron.Event, code: number, _text: string, _url: string, isMainFrame: boolean) => { if (isMainFrame && code !== -3) loadFailed = true; };
  const onGone = () => { crashed = true; };
  const onDestroyed = () => { crashed = true; }; // the page closed its own window
  try {
    contents.setAudioMuted(true);
    contents.setUserAgent(userAgent);
    contents.setWindowOpenHandler(details => { emit({ kind: 'popup-denied', url: details.url }); return { action: 'deny' }; });
    contents.on('will-attach-webview', event => event.preventDefault());
    contents.on('select-client-certificate', (event, _url, _list, callback) => { event.preventDefault(); (callback as () => void)(); });
    contents.on('destroyed', onDestroyed);
    // Belt and braces next to the request filter: a navigation to anything but public http(s) never starts.
    const guardNavigation = (event: { preventDefault(): void }, url: string) => {
      const verdict = requestVerdict(url, { type: 'mainFrame', allowOrigins: testOrigins });
      if (!verdict.allow) { event.preventDefault(); emit({ kind: 'blocked', url, detail: verdict.reason }); }
    };
    contents.on('will-navigate', (event, url) => guardNavigation(event, url));
    contents.on('will-redirect', (event, url) => guardNavigation(event, url));
    contents.on('will-frame-navigate', event => {
      guardNavigation(event, event.url);
      // An ad iframe or overlay must not move the page being read: only the page itself (or a same-origin frame) may navigate the top frame.
      if (event.isMainFrame && !event.defaultPrevented) {
        let initiatorUrl = '';
        try { initiatorUrl = event.initiator?.url || ''; } catch { /* the frame is gone */ }
        let current = pageUrl;
        try { current = liveBase(contents.getURL(), pageUrl); } catch { /* keep the typed URL */ }
        if (event.initiator && !sameOrigin(initiatorUrl, current)) { event.preventDefault(); emit({ kind: 'blocked', url: event.url, detail: 'cross-origin-top-navigation' }); }
      }
    });
    contents.on('dom-ready', onDomReady);
    contents.on('did-fail-load', onFail);
    contents.on('render-process-gone', onGone);
    ses.on('will-download', onDownload);

    // The address Chromium really connected to: a public name that answered our lookup with a public address can answer
    // Chromium's own lookup with a private one. That fails closed: drop the host's finds and end the run.
    const checkConnectedIp = (details: { url: string; ip?: string }) => {
      if (!details.ip || (testOrigins || []).some(origin => details.url.startsWith(origin)) || !connectedPrivate(details.ip, proxyAnswers.get(originOf(details.url)))) return;
      const host = hostOf(details.url);
      reboundHosts.add(host);
      rebound = true;
      const keep = candidates.filter(item => hostOf(item.url) !== host);
      candidates.length = 0; candidates.push(...keep);
      emit({ kind: 'blocked', url: details.url, detail: 'connected-private' });
    };
    activeRun = { beforeRequest: (details, callback) => {
      const verdict = requestVerdict(details.url, { type: details.resourceType, allowOrigins: testOrigins });
      const block = (reason: string) => { emit({ kind: 'blocked', url: details.url, detail: reason }); callback({ cancel: true }); };
      if (!verdict.allow) return block(verdict.reason || 'refused');
      let host = '';
      try { host = new URL(details.url).hostname; } catch { /* not a network URL */ }
      if (reboundHosts.has(host)) return block('connected-private');
      const checkDns = host && /^(https?|wss?):/i.test(details.url) && !(testOrigins || []).some(origin => details.url.startsWith(origin));
      const settle = () => {
        if (details.resourceType === 'subFrame') {
          const embed = embedPage(details.url);
          if (embed) add(embed.url, pageUrl, 'page', true);
        }
        allowed.add(details.id);
        callback({});
      };
      if (!checkDns) return settle();
      Promise.all([resolveVerdict(host), learnProxy(details.url)]).then(([verdict]) => (verdict === 'public' ? settle() : block(verdict === 'private' ? 'dns-private' : 'dns-unknown')), () => block('dns-unknown'));
    }, beforeRedirect: details => { if (runOwnsEvent(details, allowed, contents.id)) checkConnectedIp(details); }, responseStarted: details => {
      if (!runOwnsEvent(details, allowed, contents.id)) return;
      checkConnectedIp(details);
      if (rebound && reboundHosts.has(hostOf(details.url))) return;
      const requester = frameUrl(details);
      if (isAdHost(requester)) return;
      const mime = headerValue(details.responseHeaders, 'content-type');
      const kind = classifyResponse({ url: details.url, type: details.resourceType, mime, bytes: responseBytes(details.responseHeaders), status: details.statusCode });
      if (kind) add(details.url, requester, 'media', true);
      else if (isAdUrl(details.url) && /^(?:video|audio)\/|mpegurl|dash\+xml|\.(?:m3u8|mpd|mp4|webm)(?:$|\?)/i.test(`${mime || ''} ${details.url}`)) emit({ kind: 'ad-ignored', url: details.url });
    } };

    // Navigation starts now and is not awaited: redirects and aborted loads reject it, but the page may still have played.
    contents.loadURL(pageUrl, { userAgent }).catch(() => undefined);

    const timeoutMs = Math.max(2000, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    const frames = (): WebFrameMain[] => { try { return contents.isDestroyed() ? [] : contents.mainFrame.framesInSubtree.filter(frame => !frame.detached); } catch { return []; } };
    // No user gesture by default: a gesture lets any frame (an ad iframe included) navigate the top frame or open a file chooser, and
    // autoplayPolicy already lets a muted play() start without one. Only the play step uses a gesture, and only in the page's own origin.
    const runIn = async (script: string, everywhere: boolean, play = false): Promise<string[]> => {
      let targets: WebFrameMain[] = [];
      try { targets = everywhere ? frames() : contents.isDestroyed() ? [] : [contents.mainFrame]; } catch { return []; }
      let base = pageUrl;
      try { base = liveBase(contents.getURL(), pageUrl); } catch { /* keep the typed URL */ }
      const results = await Promise.all(targets.map(frame => {
        let url = '';
        try { url = frame.url; } catch { return Promise.resolve(undefined); }
        if (play && isAdHost(url)) return Promise.resolve(undefined);
        return within(frame.executeJavaScript(script, play && sameOrigin(url, base)), 2500);
      }));
      return results.filter((value): value is string => typeof value === 'string');
    };
    // The page's muted, looping, control-less videos are its background, not its video: forget them and anything they fetched.
    const noteDecorative = async () => {
      for (const raw of await runIn(DECORATIVE_SCRIPT, true)) {
        if (raw.length > 200_000) continue;
        try { for (const value of JSON.parse(raw)) if (typeof value === 'string' && /^https?:/i.test(value)) decorative.add(value.split('#')[0]); } catch { /* not a list */ }
      }
      if (!decorative.size) return;
      const keep = dropUrls(candidates, decorative);
      if (keep.length !== candidates.length) { candidates.length = 0; candidates.push(...keep); }
      if (!candidates.some(item => item.kind === 'media' || item.kind === 'page')) firstHitAt = 0;
    };
    const scan = async (countsAsHit: boolean) => {
      const [raw] = await runIn(SCAN_SCRIPT, false);
      if (!raw || raw.length > MAX_REPLY) return;
      let data: { title?: unknown; html?: unknown } = {};
      try { data = JSON.parse(raw); } catch { return; }
      if (typeof data.title === 'string' && data.title.trim()) title = data.title.trim().slice(0, 300);
      if (typeof data.html !== 'string' || data.html.length > MAX_REPLY) return;
      // The page can set its own address up to 2 MB (history.replaceState): a longer one than MAX_URL is never the base.
      let base = pageUrl;
      try { base = liveBase(contents.getURL(), pageUrl); } catch { /* keep the typed URL */ }
      for (const found of extractFromHtml(data.html, base)) if (found.url.split('#')[0] !== base.split('#')[0]) add(found.url, pageUrl, found.kind, countsAsHit, found.declared);
    };

    let nudged = false, scanned1 = false, scanned2 = false, scanned3 = false, played1 = false, played2 = false;
    while (true) {
      await sleep(TICK_MS);
      const now = Date.now();
      if (options.signal?.aborted || crashed || rebound) break;
      if (now - t0 >= timeoutMs) break;
      if (firstHitAt && now - firstHitAt >= GRACE_AFTER_FIRST_HIT_MS) {
        await noteDecorative();
        if (firstHitAt) break;
      }
      if (loadFailed && !candidates.length) break;
      if (!domReadyAt && now - t0 > 8000) domReadyAt = now; // a page that never finishes parsing still gets its turn
      if (!domReadyAt) continue;
      const since = now - domReadyAt;
      if (since >= 1500 && !nudged) { nudged = true; await runIn(NUDGE_SCRIPT, true); }
      if (since >= 2500 && !scanned1) { scanned1 = true; await scan(false); }
      if (since >= 4000 && !played1 && !firstHitAt) { played1 = true; emit({ kind: 'play-attempt', detail: (await runIn(PLAY_SCRIPT, true, true)).join(' ') }); }
      if (since >= 6500 && !scanned2) { scanned2 = true; await scan(true); }
      if (since >= 9000 && !played2 && !firstHitAt) { played2 = true; emit({ kind: 'play-attempt', detail: (await runIn(PLAY_SCRIPT, true, true)).join(' ') }); }
      if (since >= 12000 && !scanned3) { scanned3 = true; await scan(true); }
    }
    if (!options.signal?.aborted && !crashed && !rebound && Date.now() - t0 < timeoutMs + 3000) { await noteDecorative().catch(() => undefined); await scan(false).catch(() => undefined); }
    if (!title) { try { title = contents.getTitle().trim().slice(0, 300) || undefined; } catch { /* no title */ } }
    return { streams: rankCandidates(candidates).map(({ url, referer, kind }) => ({ url, referer, kind })), title, userAgent };
  } finally {
    activeRun = null; // from here on the session's permanent filter cancels everything, the window's last requests included
    ses.removeListener('will-download', onDownload);
    try { contents.removeListener('dom-ready', onDomReady); contents.removeListener('did-fail-load', onFail); contents.removeListener('render-process-gone', onGone); contents.removeListener('destroyed', onDestroyed); } catch { /* destroyed */ }
    try { if (!win.isDestroyed()) win.destroy(); } catch { /* already gone */ }
    await within(Promise.all([ses.clearStorageData(), ses.clearCache(), ses.clearHostResolverCache(), ses.clearAuthCache()]), 4000);
  }
}
