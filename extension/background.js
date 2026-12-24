/* MK Downloader service worker: sniffs media requests, keeps per-tab state, and is the only
   code that talks to the app on 127.0.0.1. Chrome kills this worker freely, so everything a
   tab needs lives in chrome.storage.session with this in-memory Map as a cache. */
importScripts('lib/detect.js', 'lib/pairing.js', 'lib/client.js', 'lib/strings.js', 'lib/tabstate.js');

const D = globalThis.MKDetect;
const P = globalThis.MKPairing;
const C = globalThis.MKClient;
const S = globalThis.MKStrings;
const TAB = globalThis.MKTab;
const t = S.t;
const PORTS = [47613, 47614, 47615, 47616, 47617];
const VERSION = chrome.runtime.getManifest().version;
const INSPECT_LIMIT_MS = 180_000;
const CALL_TIMEOUT_MS = 15_000;
const SAVE_DELAY_MS = 250;
const RESCAN_DELAY_MS = 600;
const MAX_REQUESTS = 400;
const ARMED_MS = 20_000;
/* The bridge takes 2 MB; the lists' words may fill most of it, and one frame's no more than half of that. */
const MAX_WORDS = 1_500_000;
const MAX_JOB_INDEX = 40;
const RESTORE_GAP_MS = 4_000;
const ACTIVE_JOB = new Set(['ready', 'queued', 'downloading', 'waiting', 'converting', 'reconnecting', 'paused']);
const DOWN = new Set(['offline', 'unverified', 'old-app']);

const tabs = new Map();
const dirty = new Set();
const requests = new Map();
const armed = new Map();
const inspecting = new Map();
const rescanTimers = new Map();
const restoring = new Map();
let saveTimer = null;
let appInfo = null;
let stale = false;

const ready = hydrate();

async function hydrate() {
  const stored = await chrome.storage.session.get(null);
  for (const [name, value] of Object.entries(stored)) {
    if (name.startsWith('tab:') && !tabs.has(value.tabId)) tabs.set(value.tabId, value);
  }
  if (stored.appInfo) { appInfo = stored.appInfo; S.setContext(appInfo); }
  stale = Boolean(stored.stale);
}

function tabState(tabId, url, incognito = false) {
  let tab = tabs.get(tabId);
  if (!tab) {
    tab = TAB.blankTab(tabId, url, { incognito });
    tabs.set(tabId, tab);
  }
  return tab;
}

function markDirty(tabId) {
  dirty.add(tabId);
  saveTimer ??= setTimeout(flushState, SAVE_DELAY_MS);
}

function flushState() {
  saveTimer = null;
  const batch = {};
  for (const tabId of dirty) {
    const tab = tabs.get(tabId);
    if (tab) batch[`tab:${tabId}`] = tab;
  }
  dirty.clear();
  if (Object.keys(batch).length) chrome.storage.session.set(batch).catch(() => {});
}

function elementsOf(tab) {
  return Object.entries(tab.frames).flatMap(([id, frame]) => (frame.elements || []).map((media) => ({ ...media, frame: Number(id) })));
}

function embedsOf(tab) {
  return Object.entries(tab.frames).filter(([, frame]) => frame.embed).map(([id, frame]) => ({ ...frame.embed, frame: Number(id) }));
}

function decision(tab) {
  /* A stream counts only after a scan has seen the page, so a hero video can't flash the bubble. */
  const settled = tab.streams.filter((stream) => stream.at <= tab.scannedAt);
  return D.decide({ url: tab.url, streams: settled, elements: elementsOf(tab), embeds: embedsOf(tab) });
}

function folderName() {
  const parts = String(appInfo?.directory || '').split(/[\\/]/).filter(Boolean);
  return parts.at(-1) || 'MK Downloader';
}

function viewOf(tab) {
  const result = decision(tab);
  return {
    url: tab.url, show: result.show, count: tab.items?.length || result.count, reason: result.reason, protected: result.protected,
    items: tab.items, inspecting: Boolean(tab.inspectId), inspectError: tab.inspectError, job: tab.job, offline: tab.offline,
    connection: tab.connection, stale, restorePending: !tab.jobChecked, lang: S.currentLang(), platform: S.currentPlatform(), folder: folderName()
  };
}

function push(tab) {
  const view = viewOf(tab);
  const text = view.count > 0 && view.show ? String(view.count) : '';
  chrome.action.setBadgeText({ tabId: tab.tabId, text }).catch(() => {});
  chrome.tabs.sendMessage(tab.tabId, { type: 'mk:view', view }, { frameId: 0 }).catch(() => {});
  if (view.show && !tab.jobChecked) restoreJob(tab);
}

function changed(tab) {
  markDirty(tab.tabId);
  push(tab);
}

function resetTab(tab, url, from = {}) {
  const fresh = TAB.nextPage(tab, url, from);
  tabs.set(tab.tabId, fresh);
  inspecting.delete(tab.tabId);
  markDirty(tab.tabId);
  chrome.action.setBadgeText({ tabId: tab.tabId, text: '' }).catch(() => {});
  chrome.tabs.sendMessage(tab.tabId, { type: 'mk:reset', view: viewOf(fresh) }).catch(() => {});
}

function dropTab(tabId) {
  tabs.delete(tabId);
  dirty.delete(tabId);
  inspecting.delete(tabId);
  chrome.storage.session.remove(`tab:${tabId}`).catch(() => {});
}

/* ---- Sniffing. Listeners must be registered synchronously at the top level. ----
   The worker wakes only for requests of type media, and for XHR, fetch and plugin requests whose
   URL names a manifest or a media file. Everything else on a busy page never reaches it. */

const SNIFF_FILTERS = [
  { urls: ['<all_urls>'], types: ['media'] },
  { urls: D.sniffPatterns(), types: ['xmlhttprequest', 'object', 'other'] }
];

function ownTraffic(url) {
  return url.startsWith('http://127.0.0.1:4761') || url.startsWith('http://localhost:4761');
}

/* What the page's own request said about itself. The page's pass (an Authorization header and the like) stays here, in
   memory, until the app answers that a download needs the page's session. */
function onSendHeaders(details) {
  if (ownTraffic(details.url)) return;
  if (!details.requestHeaders) return;
  requests.set(details.requestId, { ...D.requestHeaders(details.requestHeaders), refererSeen: true });
  if (requests.size > MAX_REQUESTS) requests.delete(requests.keys().next().value);
}

function onHeadersReceived(details) {
  const about = requests.get(details.requestId);
  requests.delete(details.requestId);
  if (details.statusCode >= 400 || ownTraffic(details.url)) return;
  const bytes = D.responseBytes(details.responseHeaders) ?? undefined;
  const mime = D.responseMime(details.responseHeaders);
  const kind = D.classifyRequest({ url: details.url, type: details.type, mime, bytes });
  if (details.initiator && D.isAdUrl(details.initiator)) return;
  if (!kind) {
    /* What a page sends away, and an answer without words, is no film: the few places are for what may be one. */
    if (details.method !== 'GET' || !(details.statusCode === 200 || details.statusCode === 206) || bytes === 0) return;
    const small = D.isSmallFile({ url: details.url, type: details.type, mime, bytes });
    if (small || (armed.has(details.tabId) && D.isUnnamedText({ url: details.url, mime, bytes }))) ready.then(() => recordHint(details.tabId, { url: details.url, referer: about?.referer, refererSeen: about?.refererSeen, small, frame: details.frameId }));
    return;
  }
  const stream = { url: details.url, kind, bytes, ...(details.type === 'media' ? {} : { byScript: true }), ...about, asked: details.tabId < 0 ? -1 : details.frameId, ...(details.tabId < 0 ? { by: details.initiator } : {}), ...(about?.near && details.frameId > 0 ? { near: details.initiator || '' } : {}), ...(D.isDoubtful(details.url) ? { doubt: true } : {}) };
  ready.then(async () => {
    const tabId = details.tabId < 0 ? await tabOfWorker(details.initiator) : details.tabId;
    if (tabId !== null) recordStream(tabId, stream);
  });
}

/* A service worker or shared worker has no tab. Its request belongs to the one open page of its own address, or to
   the one of them the person is looking at; when that cannot be told, to none. */
async function tabOfWorker(initiator) {
  if (!/^https?:/.test(initiator || '')) return null;
  const same = (url) => { try { return new URL(url).origin === initiator; } catch { return false; } };
  const own = [...tabs.values()].filter((tab) => !tab.incognito && (same(tab.url) || Object.values(tab.frames).some((frame) => same(frame.url))));
  if (own.length < 2) return own[0]?.tabId ?? null;
  const active = await chrome.tabs.query({ active: true, lastFocusedWindow: true }).catch(() => []);
  return own.find((tab) => active.some((item) => item.id === tab.tabId))?.tabId ?? null;
}

/* A page that starts a worker may let it fetch the film's list, where no script of ours can listen. For a short
   while that one tab's requests are seen whatever their address says; then the listener is gone again. */
function armTab(tabId) {
  if (armed.has(tabId)) return;
  const filter = { urls: ['<all_urls>'], tabId, types: ['xmlhttprequest', 'other'] };
  const sent = (details) => { if (!D.isSniffCandidate(details.url, details.type)) onSendHeaders(details); };
  const got = (details) => { if (!D.isSniffCandidate(details.url, details.type)) onHeadersReceived(details); };
  chrome.webRequest.onSendHeaders.addListener(sent, filter, ['requestHeaders', 'extraHeaders']);
  chrome.webRequest.onHeadersReceived.addListener(got, filter, ['responseHeaders', 'extraHeaders']);
  armed.set(tabId, setTimeout(() => {
    armed.delete(tabId);
    chrome.webRequest.onSendHeaders.removeListener(sent);
    chrome.webRequest.onHeadersReceived.removeListener(got);
  }, ARMED_MS));
}

function recordHint(tabId, hint) {
  const tab = tabs.get(tabId);
  if (tab && TAB.addHint(tab, hint)) markDirty(tabId);
}

for (const filter of SNIFF_FILTERS) {
  chrome.webRequest.onSendHeaders.addListener(onSendHeaders, filter, ['requestHeaders', 'extraHeaders']);
  chrome.webRequest.onHeadersReceived.addListener(onHeadersReceived, filter, ['responseHeaders', 'extraHeaders']);
}

async function recordStream(tabId, stream) {
  let tab = tabs.get(tabId);
  if (!tab) {
    /* State is created only for a page the extension can run on. */
    const page = await chrome.tabs.get(tabId).catch(() => null);
    if (!page || !/^https?:/.test(page.url || '')) return;
    tab = tabState(tabId, page.url, page.incognito);
  }
  /* The browser sends all of a site's cookies only when the page itself is of that site, not just the frame that asks. */
  if (typeof stream.near === 'string' && !D.sameHouse(stream.near, tab.url)) delete stream.near;
  if (!TAB.addStream(tab, stream)) return;
  markDirty(tabId);
  requestRescan(tabId);
}

function requestRescan(tabId) {
  if (rescanTimers.has(tabId)) return;
  rescanTimers.set(tabId, setTimeout(() => {
    rescanTimers.delete(tabId);
    chrome.tabs.sendMessage(tabId, { type: 'mk:scan' }).catch((error) => {
      /* Only a missing content script means no scan will ever come: settle now. Any other
         failure (a frame that is mid-navigation) must not mark the page as scanned. */
      if (!/Receiving end does not exist/i.test(String(error?.message || error))) return;
      const tab = tabs.get(tabId);
      if (tab) { tab.scannedAt = Date.now(); changed(tab); }
    });
  }, RESCAN_DELAY_MS));
}

/* A frame that no longer exists cannot answer; its last report must not keep a bubble alive. */
async function pruneFrames(tab) {
  const gone = [];
  /* The top frame is asked too, for what it has heard but not yet said. */
  const top = chrome.tabs.sendMessage(tab.tabId, { type: 'mk:ping' }, { frameId: 0 }).catch(() => {});
  await Promise.all(Object.keys(tab.frames).filter((id) => id !== '0').map((id) => (
    chrome.tabs.sendMessage(tab.tabId, { type: 'mk:ping' }, { frameId: Number(id) }).catch(() => { gone.push(id); })
  )));
  await top;
  for (const id of gone) delete tab.frames[id];
  if (gone.length) changed(tab);
}

/* ---- Tab lifecycle ---- */

chrome.tabs.onUpdated.addListener((tabId, info, chromeTab) => {
  if (!info.url && info.status !== 'loading') return;
  const url = info.url || chromeTab.url;
  if (!url) return;
  ready.then(() => {
    const tab = tabs.get(tabId);
    if (!tab) return;
    if (!/^https?:/.test(url)) { dropTab(tabId); return; }
    if (D.pageKey(url) !== tab.key) resetTab(tab, url, { sameDocument: true });
    else if (tab.url !== url) { tab.url = url; markDirty(tabId); }
  });
});

chrome.tabs.onRemoved.addListener((tabId) => {
  ready.then(() => dropTab(tabId));
});

/* After an install or update the open tabs still run nothing, or an orphaned old copy. */
async function injectIntoOpenTabs() {
  const open = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] });
  await Promise.all(open.map((tab) => chrome.scripting.executeScript({
    target: { tabId: tab.id, allFrames: true }, files: ['lib/detect.js', 'lib/strings.js', 'lib/ui.js', 'content.js']
  }).then(() => chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ['ear.js'], world: 'MAIN' })).catch(() => {})));
}

/* The toolbar badge colour is not kept across browser restarts, so it is set on every worker start. */
chrome.action.setBadgeBackgroundColor({ color: '#205bd8' }).catch(() => {});
try { chrome.action.setBadgeTextColor?.({ color: '#ffffff' })?.catch?.(() => {}); } catch { /* Older browsers have no text colour. */ }

/* The menu titles follow the app's language, which hello reports after the menus were created. */
function retitleMenus() {
  for (const id of ['mk-download-media', 'mk-download-link']) {
    try { chrome.contextMenus.update(id, { title: t('menu.download') })?.catch?.(() => {}); } catch { /* The menu is not there yet. */ }
  }
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'mk-download-media', title: t('menu.download'), contexts: ['video', 'audio'] });
    chrome.contextMenus.create({ id: 'mk-download-link', title: t('menu.download'), contexts: ['link'], targetUrlPatterns: D.linkMenuPatterns() });
  });
  injectIntoOpenTabs();
});

chrome.action.onClicked.addListener((chromeTab) => {
  chrome.tabs.sendMessage(chromeTab.id, { type: 'mk:toggle' }, { frameId: 0 }).catch(() => {});
});

chrome.contextMenus.onClicked.addListener((info, chromeTab) => {
  if (!chromeTab?.id || chromeTab.id < 0) return;
  ready.then(async () => {
    const pageUrl = info.pageUrl || chromeTab.url;
    const tab = tabState(chromeTab.id, pageUrl, chromeTab.incognito);
    const web = (value) => /^https?:/.test(value || '');
    const source = web(info.srcUrl) ? info.srcUrl : web(info.linkUrl) ? info.linkUrl : null;
    if (!source) return;
    const stored = await chrome.storage.local.get('choice');
    const choice = stored.choice || { format: 'mp4', quality: 1080, bitrate: 192 };
    const format = info.mediaType === 'audio' ? 'mp3' : choice.format;
    const request = { url: source, title: chromeTab.title, format, quality: format === 'mp3' ? choice.bitrate : choice.quality };
    const result = await startDownload(tab, request);
    chrome.tabs.sendMessage(chromeTab.id, { type: 'mk:started', result, request }, { frameId: 0 }).catch(() => {});
  });
});

/* A message on this port is what holds the worker up during a long inspect. */
chrome.runtime.onConnect.addListener((port) => {
  if (port.name === 'mk-keepalive') port.onMessage.addListener(() => {});
});

/* ---- Bridge client ---- */

function browserName() {
  return C.browserFromBrands(navigator.userAgentData?.brands);
}

/* The key sits in the extension folder, where a web page cannot read it. */
async function readKey() {
  try {
    const response = await fetch(chrome.runtime.getURL('pairing.json'), { cache: 'no-store' });
    return response.ok ? P.parseKeyFile(await response.text()) : null;
  } catch { return null; }
}

async function transport(port, path, raw, headers, timeoutMs) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: raw,
    signal: AbortSignal.timeout(timeoutMs), credentials: 'omit', cache: 'no-store'
  });
  const json = await response.json().catch(() => null);
  return { status: response.status, json };
}

function handleHello(reply) {
  const langChanged = !appInfo || appInfo.lang !== reply.lang;
  const wording = appInfo && (appInfo.lang !== reply.lang || appInfo.platform !== reply.platform);
  appInfo = { lang: reply.lang, platform: reply.platform, directory: reply.directory };
  S.setContext(appInfo);
  chrome.storage.session.set({ appInfo }).catch(() => {});
  /* A new language or platform changes every open panel, so each tab is told at once. */
  if (wording) for (const tab of tabs.values()) changed(tab);
  if (langChanged) retitleMenus();
  /* The app shipped a newer extension on disk. Reload once per version: if the folder is
     not updated yet, reloading again would loop forever, so the panel says the copy is stale. */
  chrome.storage.local.get('reloadedFor').then(({ reloadedFor }) => {
    const action = C.helloAction(reply, { version: VERSION, reloadedFor, compare: D.compareVersions });
    stale = action === 'stale';
    chrome.storage.session.set({ stale }).catch(() => {});
    if (action === 'reload') chrome.storage.local.set({ reloadedFor: reply.extensionVersion }).then(() => chrome.runtime.reload());
  });
}

const client = C.createClient({ ports: PORTS, version: VERSION, browser: browserName, readKey, transport, onHello: handleHello });

async function bridge(path, body, timeoutMs = CALL_TIMEOUT_MS) {
  const reply = await client.call(path, body, timeoutMs);
  if (reply.code === 'busy' && !reply.error) reply.error = t('error.slow');
  return reply;
}

function failure(error) {
  if (error instanceof C.BridgeDown) {
    const text = { offline: 'offline.title', unverified: 'unverified.title', 'old-app': 'old-app.title' }[error.code] || 'error.talk';
    return { ok: false, code: error.code, error: t(text) };
  }
  return { ok: false, code: 'failed', error: t('error.talk') };
}

/* Remembers on the tab whether the app could be reached at the last call. */
function applyConnection(tab, reply) {
  tab.offline = DOWN.has(reply.code);
  tab.connection = tab.offline ? reply.code : 'ok';
}

async function readCookies([page, ...others], whole) {
  const seen = new Map();
  const host = (url) => new URL(url).hostname;
  /* For a stream on another site, only the cookies that the browser itself sends from this page to that site. */
  const abroad = async (url) => (await chrome.cookies.getAll({ url })).filter((cookie) => whole || host(url) === host(page) || cookie.sameSite === 'no_restriction');
  for (const found of [await chrome.cookies.getAll({ url: page }), ...await Promise.all(others.map(abroad))]) {
    for (const cookie of found) {
      seen.set(`${cookie.domain}|${cookie.path}|${cookie.name}`, cookie);
    }
  }
  return D.netscapeCookies([...seen.values()]);
}

/* Cookies exist only inside the one request that needs them: the page's and the target's, from
   this window's own store. Null means this tab may not share them. */
async function cookiesFor(tab, targetUrl) {
  const scope = D.cookieScope({ incognito: tab.incognito, pageUrl: tab.url, targetUrl });
  if (scope.refuse) return null;
  const stream = TAB.allStreams(tab).find((item) => item.url === targetUrl);
  /* An address that only the page names, and that the browser never asked for, is no reason to read another site's cookies. */
  if (stream && stream.asked === undefined) return readCookies([tab.url]);
  return readCookies(scope.urls, stream ? stream.near : !TAB.directSources(tab).some((source) => source.url === targetUrl));
}

/* The headers the page itself added to its requests, each with the address it added them to. Only for a stream of this page. */
const passesFor = (tab, url) => (TAB.allStreams(tab).some((stream) => stream.url === url) ? TAB.allStreams(tab).filter((stream) => stream.sent).map((stream) => ({ url: stream.url, sent: stream.sent })) : undefined);

const refusal = () => ({ ok: false, code: 'incognito', error: t('incognito.refuse') });

async function withSession(tab, path, body, targetUrl, needsNow = false) {
  if (!needsNow) {
    const first = await bridge(path, body);
    if (first.ok || first.code !== 'needs-session') return first;
  }
  const cookies = await cookiesFor(tab, targetUrl);
  if (cookies === null) return refusal();
  return bridge(path, { ...body, cookies, sent: passesFor(tab, targetUrl) });
}

/* ---- What the panel asks for ---- */

/* The referer for an address of this page, '' for none. */
function refererTo(tab, url) {
  const all = [...TAB.allStreams(tab), ...TAB.directSources(tab, tab.url), ...(tab.hints || [])];
  /* A list without an address of its own goes by the address of the page it was read on. */
  const known = all.find((stream) => stream.url === url) || all.find((stream) => !/^https?:/.test(stream.url) && (stream.referer || tab.url) === url);
  return D.refererOf(known || { url, bare: tab.frames[0]?.bare }, tab.url);
}

function streamsFor(tab) {
  const known = D.rankStreams(D.usefulStreams(tab.streams, elementsOf(tab)));
  /* `reader` holds the words of a list; `frame` is whose stream it is. */
  const entry = (stream) => ({ url: stream.url, kind: stream.kind, referer: D.refererOf(stream, tab.url), ...(/^https?:/.test(stream.url) ? {} : { page: stream.referer || tab.url }), origin: stream.origin, track: stream.track, fed: stream.fed, before: stream.before, words: stream.list, reader: stream.frame, frame: TAB.frameOf(tab, stream) });
  const list = known.map(entry);
  /* What the page's players name by themselves: before the other files, in the page's order, the watched one first. */
  const watched = D.rankPlayers(elementsOf(tab))[0]?.src;
  const sources = TAB.directSources(tab, tab.url).filter(({ url }, index, all) => !list.some((stream) => stream.url === url) && all.findIndex((other) => other.url === url) === index);
  const first = list.findIndex((stream) => stream.kind === 'file');
  list.splice(first < 0 ? list.length : first, 0, ...[...sources.filter(({ url }) => url === watched), ...sources.filter(({ url }) => url !== watched)].slice(0, 20).map((source) => ({ url: source.url, kind: 'file', referer: D.refererOf(source, tab.url), frame: source.frame })));
  for (const embed of embedsOf(tab)) { const url = embed.canonical || embed.url; list.push({ url, kind: 'page', referer: refererTo(tab, url), frame: embed.frame }); }
  for (const hint of tab.hints || []) list.push({ url: hint.url, kind: 'maybe', referer: D.refererOf(hint, tab.url), frame: hint.frame, ...(hint.small ? { unsure: true } : {}) });
  for (const stream of tab.past || []) if (!list.some(({ url }) => url === stream.url)) list.push({ ...entry(stream), unsure: true });
  return list;
}

/* The words of the lists the page read, from the frames that read them. Only a page the person pressed the button on
   is asked, and only then: the worker keeps none of it. */
async function withWords(tab, list) {
  const frames = new Map();
  for (const { words, reader } of list) if (words) frames.set(reader || 0, [...(frames.get(reader || 0) || []), words]);
  const texts = {};
  await Promise.all([...frames].map(async ([frameId, ids]) => {
    Object.assign(texts, await chrome.tabs.sendMessage(tab.tabId, { type: 'mk:lists', ids }, { frameId }).catch(() => null));
  }));
  const sizeOf = (text) => new Blob([JSON.stringify(text)]).size;
  const room = new Map();
  let left = MAX_WORDS;
  const taken = new Map();
  /* The page's own frame first: an advert's long list must not push the film's out. */
  for (const { words, reader: frame = 0 } of [...list].sort((a, b) => Number(Boolean(a.reader)) - Number(Boolean(b.reader)))) {
    const text = texts[words];
    if (typeof text !== 'string' || !text || text.length > left || taken.has(words)) continue;
    const size = sizeOf(text), own = room.get(frame) ?? MAX_WORDS / 2;
    if (size > left || (frame && size > own)) continue;
    left -= size;
    room.set(frame, own - size);
    taken.set(words, text);
  }
  return list.map(({ words, reader, ...stream }) => (taken.has(words) ? { ...stream, text: taken.get(words) } : stream)).filter((stream) => stream.text || /^https?:/.test(stream.url));
}

/* Inspect is a start call plus short polls, so no single fetch outlives the worker. The id
   sits in tab state, which lets a freshly woken worker carry on polling. */
function finishInspect(tab, reply) {
  tab.inspectId = null;
  applyConnection(tab, reply);
  tab.items = reply.ok ? reply.items : null;
  tab.inspectError = reply.ok || tab.offline ? null : { code: reply.code, error: reply.code === 'busy' ? t('inspect.busy') : reply.error };
  changed(tab);
  return reply;
}

/* How the check stands, without asking the app. The panel's clock, the panel itself and a waiting Download may all ask. */
function checkState(tab) {
  if (tab.items) return { ok: true, done: true, items: tab.items };
  if (tab.inspectId || inspecting.has(tab.tabId)) return { ok: true, done: false };
  return tab.inspectError ? { ok: false, ...tab.inspectError } : { ok: true, done: true, items: null };
}

/* One check of a tab at a time: whoever asks while it starts gets the same. A new page or a new film in its player drops it (`inspecting`). */
function startInspect(tab, withCookies = false) {
  const known = inspecting.get(tab.tabId);
  if (known) return known.run;
  const entry = {};
  inspecting.set(tab.tabId, entry);
  entry.run = (async () => {
    if (!withCookies) await pruneFrames(tab);
    return beginInspect(tab, entry, withCookies);
  })().finally(() => { if (inspecting.get(tab.tabId) === entry) inspecting.delete(tab.tabId); });
  return entry.run;
}

async function beginInspect(tab, entry, withCookies) {
  const streams = await withWords(tab, streamsFor(tab));
  const body = { pageUrl: tab.url, pageTitle: tab.title, streams, players: D.rankPlayers(elementsOf(tab)), all: true, userAgent: navigator.userAgent };
  if (withCookies) {
    /* The first stream the browser itself was seen to ask for; the page's word alone is not enough. */
    const target = (streams.find((stream) => TAB.allStreams(tab).some((item) => item.url === stream.url && item.asked !== undefined)) || {}).url;
    const cookies = await cookiesFor(tab, target);
    if (cookies === null) return finishInspect(tab, refusal());
    body.cookies = cookies;
    body.streams = streams.map((stream) => ({ ...stream, sent: TAB.allStreams(tab).find((item) => item.url === stream.url)?.sent }));
  }
  const reply = await bridge('/v1/inspect', body).catch(failure);
  const current = tabs.get(tab.tabId);
  if (!current) return reply;
  /* The player got another film while the check started: that one is checked. */
  if (inspecting.get(tab.tabId) !== entry) return current === tab ? inspect(current) : checkState(current);
  if (reply.code === 'needs-session' && !withCookies) return beginInspect(current, entry, true);
  if (!reply.ok) return finishInspect(current, reply);
  current.inspectId = reply.inspectId;
  current.inspectWithCookies = withCookies;
  current.inspectAt = Date.now();
  current.inspectError = null;
  applyConnection(current, reply);
  changed(current);
  return { ok: true, done: false };
}

async function pollInspect(tab) {
  const id = tab.inspectId;
  if (!id) return checkState(tab);
  if (Date.now() - tab.inspectAt > INSPECT_LIMIT_MS) {
    return finishInspect(tab, { ok: false, code: 'failed', error: t('inspect.slow') });
  }
  const reply = await bridge('/v1/inspect/result', { inspectId: id }).catch(failure);
  const current = tabs.get(tab.tabId);
  if (!current) return reply;
  if (current.inspectId !== id) return checkState(current);
  /* No answer this time: the check itself goes on. */
  if ((reply.ok && !reply.done) || reply.code === 'busy') return checkState(current);
  if (reply.code === 'needs-session' && !current.inspectWithCookies) {
    current.inspectId = null;
    markDirty(current.tabId);
    return startInspect(current, true);
  }
  return finishInspect(current, reply);
}

async function inspect(tab) {
  if (tab.items) return { ok: true, done: true, items: tab.items };
  if (tab.inspectId) return pollInspect(tab);
  return startInspect(tab);
}

async function rememberJob(tab, jobId) {
  const { jobIndex = {} } = await chrome.storage.local.get('jobIndex');
  jobIndex[tab.key] = { jobId, at: Date.now() };
  const newest = Object.entries(jobIndex).sort((a, b) => b[1].at - a[1].at).slice(0, MAX_JOB_INDEX);
  await chrome.storage.local.set({ jobIndex: Object.fromEntries(newest) });
}

async function startDownload(tab, request) {
  await pruneFrames(tab);
  /* Pressed before the check has ended, on a page where one address is only half of the film. An app that had no time has checked nothing. */
  const checked = Boolean(tab.inspectError) && !['busy', 'not-ready'].includes(tab.inspectError.code);
  if (!request.url && D.needsCheck({ pageUrl: tab.url, streams: tab.streams, elements: elementsOf(tab), checked })) return { ok: false, code: 'check-again', error: t('start.failed') };
  const fallback = D.downloadTarget({ pageUrl: tab.url, streams: tab.streams, elements: elementsOf(tab), embeds: embedsOf(tab) });
  const url = request.url || fallback.url;
  const body = {
    url, ref: request.ref, pageUrl: tab.url, title: request.title || undefined, thumbnail: request.thumbnail || undefined, format: request.format, quality: request.quality,
    live: Boolean(request.live), playlistIndex: request.playlistIndex, referer: refererTo(tab, url), userAgent: navigator.userAgent
  };
  /* What could only be read with the page's session can only be saved with it. */
  const reply = await withSession(tab, '/v1/download', body, url, Boolean(request.ref && tab.inspectWithCookies)).catch(failure);
  applyConnection(tab, reply);
  /* The app was started again, or has read many other pages since: what it told of this one is no longer good. */
  if (reply.code === 'check-again') { tab.items = null; tab.inspectId = null; tab.inspectError = null; }
  if (reply.ok) {
    tab.jobReferer = reply.referer ?? body.referer;
    tab.job = {
      jobId: reply.jobId, url, title: request.title || '', thumbnail: request.thumbnail, status: 'queued', progress: 0,
      format: request.format, quality: request.quality, live: Boolean(request.live), hasFile: false
    };
    /* A private window leaves nothing behind in the extension's disk storage. */
    if (!tab.incognito) await rememberJob(tab, reply.jobId);
  }
  changed(tab);
  return reply;
}

/* The app forgets a job's context on restart, so a retry always carries it again. */
async function retryJob(tab, needsNow = false) {
  const body = { jobId: tab.job.jobId, action: 'retry', referer: tab.jobReferer ?? refererTo(tab, tab.job.url), userAgent: navigator.userAgent };
  return withSession(tab, '/v1/job', body, tab.job.url, needsNow).catch(failure);
}

async function fetchJob(tab) {
  const reply = await bridge('/v1/jobs', { ids: [tab.job.jobId] }).catch(failure);
  applyConnection(tab, reply);
  if (reply.ok) {
    const job = reply.jobs.find((item) => item.jobId === tab.job.jobId);
    tab.job = job && job.status !== 'cancelled' ? job : null;
  }
}

async function tickJob(tab) {
  if (!tab.job) return;
  await fetchJob(tab);
  /* A job that needs the sign-in the browser already has gets one retry with it. A recording never restarts. */
  const job = tab.job;
  if (job?.code === 'needs-session' && !job.live && tab.sessionRetried !== job.jobId) {
    tab.sessionRetried = job.jobId;
    await retryJob(tab, true);
    await fetchJob(tab);
  }
  changed(tab);
}

/* On page load, pick an active job for this URL back up. /v1/jobs carries no page data. The page
   counts as checked only once the app has answered, so a browser that starts before the app
   still reattaches later. */
async function restoreJob(tab) {
  if (tab.job) { tab.jobChecked = true; markDirty(tab.tabId); return; }
  const last = restoring.get(tab.tabId) || 0;
  if (Date.now() - last < RESTORE_GAP_MS) return;
  restoring.set(tab.tabId, Date.now());
  const { jobIndex = {} } = await chrome.storage.local.get('jobIndex');
  const reply = await bridge('/v1/jobs', {}).catch(failure);
  if (!reply.ok) return;
  const current = tabs.get(tab.tabId);
  if (!current || current.key !== tab.key) return;
  current.jobChecked = true;
  const remembered = jobIndex[tab.key]?.jobId;
  const target = D.downloadTarget({ pageUrl: tab.url }).url;
  const job = reply.jobs.find((item) => (ACTIVE_JOB.has(item.status) || item.status === 'interrupted') && (item.jobId === remembered || item.url === target));
  if (job && !current.job) current.job = job;
  changed(current);
}

async function jobAction(tab, action) {
  if (!tab.job) return { ok: false, code: 'failed', error: t('job.gone') };
  const reply = action === 'retry' ? await retryJob(tab) : await bridge('/v1/job', { jobId: tab.job.jobId, action }).catch(failure);
  applyConnection(tab, reply);
  if (reply.ok && (action === 'cancel' || action === 'retry' || action === 'stop')) await tickJob(tab);
  else if (!reply.ok) changed(tab);
  return reply;
}

async function pingApp() {
  try { await client.find(); return { ok: true }; } catch (error) { return failure(error); }
}

async function handle(message, sender) {
  await ready;
  const tabId = sender.tab?.id;
  if (tabId === undefined) return null;
  const tab = tabState(tabId, sender.tab.url, sender.tab.incognito);
  /* A top frame loading after a reload or SPA reset is the first to know the real URL. */
  if (sender.frameId === 0 && TAB.needsReset(tab, { pageUrl: message.pageUrl, loadId: message.loadId })) {
    resetTab(tab, message.pageUrl || tab.url, { loadId: message.loadId, sameDocument: Boolean(tab.loadId) && tab.loadId === message.loadId });
    return handle(message, sender);
  }
  if (sender.frameId === 0 && message.loadId && !tab.loadId) { TAB.adoptLoad(tab, message.loadId); markDirty(tabId); }
  if (sender.frameId === 0) tab.title = sender.tab.title;
  switch (message.type) {
    case 'boot':
      if (sender.frameId === 0) { tab.frames = {}; tab.jobChecked = false; markDirty(tabId); }
      return viewOf(tab);
    case 'report':
      TAB.recordReport(tab, sender.frameId, message);
      changed(tab);
      return null;
    case 'heard': {
      const stream = D.heardStream(message.stream);
      /* A frame with the opened page's own address was written by that page: it is no advert's, whatever the address says. */
      if (!stream || (sender.frameId !== 0 && D.isAdUrl(stream.referer || '') && stream.referer.split('#')[0] !== tab.url.split('#')[0])) return null;
      if (message.stream.unsure === true) recordHint(tabId, { url: stream.url, referer: stream.referer, bare: stream.bare, small: true, frame: sender.frameId });
      else await recordStream(tabId, { ...stream, frame: sender.frameId });
      return null;
    }
    case 'worker':
      armTab(tabId);
      return null;
    case 'swap':
      /* An ad iframe rotating its video must not reset the page's own list. */
      if (sender.frameId === 0) { TAB.applySwap(tab, { renewed: message.renewed === true }); inspecting.delete(tabId); changed(tab); }
      return null;
    case 'inspect':
      return inspect(tab);
    case 'inspect-poll':
      return pollInspect(tab);
    case 'download':
      return startDownload(tab, message.request);
    case 'tick':
      await tickJob(tab);
      return viewOf(tab);
    case 'restore':
      await restoreJob(tab);
      return viewOf(tab);
    case 'job':
      return jobAction(tab, message.action);
    case 'clear-job':
      tab.job = null;
      changed(tab);
      return null;
    case 'ping-app': {
      const reply = await pingApp();
      applyConnection(tab, reply);
      changed(tab);
      return reply;
    }
    case 'show-app':
      return bridge('/v1/show', {}).catch(failure);
    default:
      return null;
  }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  handle(message, sender).then(respond, () => respond({ ok: false, code: 'failed', error: t('error.generic') }));
  return true;
});
