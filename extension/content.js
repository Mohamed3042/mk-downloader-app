/* MK Downloader content script. Every frame scans for media and reports it; the top frame also
   draws the bubble and panel. All app calls go through the service worker, never from here. */
(() => {
  'use strict';

  const D = globalThis.MKDetect;
  const S = globalThis.MKStrings;
  const t = S.t;
  const { h, icon, ring, applyStyles, isolateIn } = globalThis.MKUI;

  /* A re-injected copy replaces any earlier one in this world. */
  try { globalThis.__mkContent?.dispose(); } catch { /* It was already orphaned. */ }

  const isTop = window.top === window;
  /* Tells the worker that this document is a new page, even when the address is the same. */
  const loadId = `${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
  const SCAN_MS = 2000;
  const PING_MS = 20000;
  const TICK_MS = 1000;
  const MAX_CHECKS = 4;
  const OFFLINE_TICK_MS = 5000;
  const OFFLINE_RETRY_MS = 3000;
  const RESTORE_MS = 8000;
  const START_WAIT_MS = 8000;
  const HIDDEN_NOTE_MS = 6000;
  const SWAP_SETTLE_MS = 700;
  const DONE_MS = 8000;
  const FADE_MS = 3000;
  const EDGE = 16;
  const BUBBLE = 52;
  const DRAG_PX = 4;
  const GAP = 10;
  const HOST_MARK = 'data-mk-downloader';
  const ACTIVE = new Set(['ready', 'queued', 'downloading', 'waiting', 'converting', 'reconnecting', 'paused']);
  const DOWN = new Set(['offline', 'unverified', 'old-app']);
  const DEFAULT_CHOICE = { format: 'mp4', quality: 1080, bitrate: 192 };
  const BITRATES = [128, 192, 256, 320];

  const stop = new AbortController();
  const { signal } = stop;
  let disposed = false;

  function alive() {
    try { return Boolean(chrome.runtime?.id); } catch { return false; }
  }

  /* ---- Messaging. The port holds the worker up while a long call is pending. ---- */

  let holds = 0;
  let keepPort = null;
  let keepTimer = null;

  function openKeepalive() {
    if (keepPort || !alive()) return;
    keepPort = chrome.runtime.connect({ name: 'mk-keepalive' });
    keepPort.onDisconnect.addListener(() => {
      keepPort = null;
      void chrome.runtime.lastError;
      if (holds > 0 && !disposed) openKeepalive();
    });
  }

  function hold() {
    holds += 1;
    if (holds > 1) return;
    openKeepalive();
    keepTimer = setInterval(() => {
      try { keepPort?.postMessage('ping'); } catch { keepPort = null; openKeepalive(); }
    }, PING_MS);
  }

  function release() {
    holds -= 1;
    if (holds > 0) return;
    clearInterval(keepTimer);
    keepTimer = null;
    try { keepPort?.disconnect(); } catch { /* Worker already gone. */ }
    keepPort = null;
  }

  async function send(message, retries = message.type === 'download' || message.type === 'job' ? 0 : 1) {
    if (!alive()) { dispose(); return null; }
    try {
      const reply = await chrome.runtime.sendMessage(message);
      if (reply !== undefined) return reply;
    } catch { /* The worker died mid-call; it wakes again on the retry. */ }
    if (retries > 0 && !disposed) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      return send(message, retries - 1);
    }
    return null;
  }

  async function call(message) {
    hold();
    try { return await send(message); } finally { release(); }
  }

  /* ---- Media scan (every frame) ---- */

  const encrypted = new WeakSet();
  const lastSrc = new WeakMap();
  let shadowRoots = [];
  let scans = 0;
  let lastReport = '';
  let lastDomSize = -1;

  function domSize() {
    return document.getElementsByTagName('*').length;
  }

  /* The plain elements that may carry a shadow root. They are looked at only once the page is ready, and later only
     on a page that is known to hang shadow roots on them: that costs one call for each of them. */
  const PLAIN_HOSTS = new Set(['article', 'aside', 'blockquote', 'body', 'div', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'main', 'nav', 'p', 'section', 'span']);
  let plainHosts = false;
  let plainLooked = false;
  const watchedRoots = new WeakSet();

  function refreshShadowRoots() {
    const found = [];
    const plain = plainHosts || (!plainLooked && document.readyState === 'complete');
    if (plain) plainLooked = true;
    const walk = (root) => {
      for (const element of root.querySelectorAll('*')) {
        const own = element.localName.includes('-');
        if (!own && !(plain && PLAIN_HOSTS.has(element.localName))) continue;
        const shadow = element.shadowRoot || chrome.dom?.openOrClosedShadowRoot?.(element);
        if (!shadow || element === host) continue;
        if (!own) plainHosts = true;
        found.push(shadow);
        watchRoot(shadow);
        walk(shadow);
      }
    };
    if (document.documentElement) walk(document);
    shadowRoots = found;
    lastDomSize = domSize();
  }

  /* Media events stay inside a shadow root, so each root is listened to like the document is. */
  function watchRoot(root) {
    if (watchedRoots.has(root)) return;
    watchedRoots.add(root);
    watchMedia(root);
  }

  /* Walk eagerly while the page settles (about 48 s), then every 10 s but only if the page grew
     or shrank, so a player mounted late or after a navigation is still found. */
  function shadowWalkDue() {
    if (scans < 24) return scans % 4 === 0 || (!plainLooked && document.readyState === 'complete');
    return scans % 5 === 0 && domSize() !== lastDomSize;
  }

  function mediaElements() {
    const list = [...document.getElementsByTagName('video'), ...document.getElementsByTagName('audio')];
    for (const shadow of shadowRoots) list.push(...shadow.querySelectorAll('video,audio'));
    return list;
  }

  /* A bar to move through the film, made by the page and lying in the player's own place. A background loop has none. */
  function hasSeekBar(element, box) {
    let node = element.parentElement || element.getRootNode().host;
    for (let level = 0; node && level < 5; level += 1) {
      const around = node.getBoundingClientRect();
      if (around.width * around.height > 1.4 * box.width * box.height) return false;
      if (node.querySelector('[role="slider"],input[type="range"]')) return true;
      node = node.parentElement || node.getRootNode().host;
    }
    return false;
  }

  function measure(element) {
    const box = element.getBoundingClientRect();
    const src = element.currentSrc || element.src || element.querySelector('source[src]')?.src || '';
    lastSrc.set(element, element.currentSrc || element.src || '');
    /* A MediaStream is a camera or a call, never a file. Other srcObjects are worker-fed players, like Twitch. */
    const object = element.srcObject;
    const camera = typeof MediaStream !== 'undefined' && object instanceof MediaStream;
    /* No more of a player counts than its frame can show: a frame of one pixel may hold one of any size. */
    const view = viewportSize();
    const media = {
      tag: element.localName, width: Math.min(box.width, view.width), height: Math.min(box.height, view.height), src, hasSource: !camera && Boolean(src || object),
      visible: box.width > 0 && box.height > 0 && element.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
      readyState: element.readyState, videoWidth: element.videoWidth || 0, duration: element.duration,
      muted: element.muted, volume: element.volume, loop: element.loop, controls: element.controls
    };
    media.chosen = chosen.has(element);
    if (D.isDecorative(media)) media.controls = hasSeekBar(element, box);
    return {
      box, tag: element.localName, src: src.length > 2000 ? '' : src, decorative: D.isDecorative(media), qualifies: D.qualifiesElement(media), large: D.isLargeMedia(media),
      protected: Boolean(element.mediaKeys) || encrypted.has(element), ...D.standing({ ...media, box, ended: element.ended, paused: element.paused, at: element.currentTime }, view)
    };
  }

  /* A player that is not in the page: the ear saw it start. Only a real piece of sound or film counts, never a click or a loop. */
  function looseMedia() {
    return [...loose.values()].reverse().filter((media) => !media.inPage).map((media) => ({
      tag: media.tag, src: media.src, decorative: false, qualifies: D.qualifiesLoose(media), large: false, protected: false, ...D.standing({ ...media, width: 0, height: 0 }, null)
    }));
  }

  function buildReport() {
    /* A frame under an advert's address counts only with a film longer than an advert. The page the person opened is never an advert. */
    const own = frameUrl(), adFrame = !isTop && D.isAdUrl(own) && own !== openedUrl();
    const elements = [...D.markFront(mediaElements().map(measure)), ...looseMedia()].filter((media) => !D.isAdElement({ src: media.src, duration: media.len }) && !(adFrame && !D.outlastsAds(own, media.len)));
    if (isTop) return { elements, embed: null };
    const rule = D.pageRule(location.href);
    const sized = window.innerWidth >= 200 && window.innerHeight >= 100;
    if (!rule || !sized || (rule.needsMedia && !elements.some((media) => media.large))) return { elements, embed: null };
    return {
      elements: elements.filter((media) => media.protected).map((media) => ({ ...media, qualifies: false })),
      embed: { url: location.href, canonical: rule.canonical, site: rule.site }
    };
  }

  let audioOnly = false;

  function scan(force = false) {
    if (disposed) return;
    if (!alive()) { dispose(); return; }
    if (shadowWalkDue()) refreshShadowRoots();
    scans += 1;
    const report = buildReport();
    const live = report.elements.filter((media) => media.qualifies);
    audioOnly = live.length > 0 && live.every((media) => media.tag === 'audio');
    const text = JSON.stringify(report);
    if (!force && text === lastReport) return;
    if (!force && !lastReport && !report.elements.length && !report.embed) return;
    lastReport = text;
    send({ type: 'report', pageUrl: isTop ? location.href : undefined, loadId: isTop ? loadId : undefined, frameUrl: frameUrl(), ...(unnamed() ? { bare: true } : {}), ...report }, 0);
  }

  /* A frame the page wrote itself (about:blank, srcdoc, a blob) has no address of its own; its requests go out under the page's. */
  function frameUrl() {
    return [location.href, document.baseURI].find((url) => /^https?:/.test(url)) || '';
  }

  /* The address of the opened page. Only a frame that this page wrote itself can read it and has the same one. */
  function openedUrl() {
    try { return window.top.document.baseURI; } catch { return ''; }
  }

  /* The page asks the browser to name it to nobody. (A header can ask the same: that shows only in what the browser sends.) */
  function unnamed() {
    const wish = document.querySelector('meta[name="referrer" i]') || writer()?.querySelector('meta[name="referrer" i]');
    return /^\s*(?:no-referrer|never)\s*$/i.test(wish?.content || '');
  }

  /* The page that wrote this frame itself, whose wishes hold in it too. */
  function writer() {
    if (isTop || /^https?:/.test(location.href)) return null;
    try { return window.parent.document; } catch { return null; }
  }

  /* The player replaced its media while the address stayed: what was read about the old video
     (qualities, streams) is stale. Checked after the new source has had time to settle, so a
     player that only reloads the same file does not count. */
  function watchSwap(event) {
    const element = event.target;
    if (!(element instanceof HTMLMediaElement)) return;
    const before = lastSrc.get(element);
    setTimeout(() => {
      const now = element.currentSrc || element.src || '';
      lastSrc.set(element, now);
      if (before && now && now !== before) send({ type: 'swap', loadId: isTop ? loadId : undefined }, 0);
    }, SWAP_SETTLE_MS);
  }

  /* The page took the player away and put a new one in its place: the same, told when the new one starts. */
  let lastPlayer = null;
  function watchRenewal(event) {
    const element = event.target, before = lastPlayer?.deref();
    if (!(element instanceof HTMLMediaElement) || element === before) return;
    lastPlayer = new WeakRef(element);
    if (before && !before.isConnected && lastSrc.get(before)) send({ type: 'swap', renewed: true, loadId: isTop ? loadId : undefined }, 0);
  }

  /* A frame that goes away takes its media with it. */
  window.addEventListener('pagehide', () => {
    if (!isTop && lastReport) send({ type: 'report', elements: [], embed: null, frameUrl: frameUrl() }, 0);
  }, { signal });

  let scanSoonTimer = null;
  function scanSoon() {
    clearTimeout(scanSoonTimer);
    scanSoonTimer = setTimeout(() => scan(), 150);
  }

  /* The player that starts right after a real press in its own frame is the one the person chose. */
  const PRESS_MS = 1500;
  const chosen = new WeakSet();
  let pressedAt = -Infinity;
  for (const name of ['pointerup', 'keydown']) window.addEventListener(name, (event) => { if (event.isTrusted) pressedAt = event.timeStamp; }, { capture: true, passive: true, signal });
  function noteChoice(event) {
    if (event.target instanceof HTMLMediaElement && event.timeStamp - pressedAt < PRESS_MS) chosen.add(event.target);
  }

  function watchMedia(root) {
    const options = { capture: true, signal, passive: true };
    root.addEventListener('emptied', watchSwap, options);
    root.addEventListener('play', noteChoice, options);
    root.addEventListener('play', watchRenewal, options);
    for (const name of ['loadedmetadata', 'play', 'emptied', 'volumechange']) root.addEventListener(name, scanSoon, options);
    root.addEventListener('encrypted', (event) => {
      /* A script can send such an event itself: only the browser's own tells of a lock. */
      if (event.isTrusted && event.target instanceof HTMLMediaElement) { encrypted.add(event.target); scanSoon(); }
    }, options);
  }
  watchMedia(document);

  /* ---- The page ear (every frame): what the page's own player read. All of it is only the page's word. ---- */

  const MAX_LISTS = 24;
  const MAX_LIST_CHARS = 8_000_000;
  const FILE_WAIT_MS = 1200;
  const lists = new Map();
  const loose = new Map();
  const MAX_LOOSE = 20;
  const plays = (media) => !media.paused && !media.ended;
  let lastTrack = '';
  const shapes = new Map();
  const waiting = new Map();
  let listCount = 0;
  let workerTold = false;

  /* What the top frame says names its page, so the worker can tell a new page from the old one. */
  const say = (stream) => send({ type: 'heard', pageUrl: isTop ? location.href : undefined, loadId: isTop ? loadId : undefined, stream: { ...stream, referer: frameUrl(), ...(unnamed() ? { bare: true } : {}) } }, 0);
  const web = (url) => typeof url === 'string' && url.length <= 8192 && /^https?:/.test(url);

  function hearList({ kind, url, text }) {
    if ((kind !== 'hls' && kind !== 'dash') || typeof url !== 'string' || typeof text !== 'string') return;
    /* A live list is read again and again, sometimes under a new address each time: it stays one entry with the newest words. */
    const key = D.listKey(url, text);
    let known = lists.get(key);
    const other = !known && key.startsWith('live ') ? [...lists].find(([name, entry]) => name.startsWith('live ') && D.sameChannel(entry, { url, text })) : null;
    if (other) { known = other[1]; lists.delete(other[0]); lists.set(key, known); }
    if (known?.left) { known.left = false; known.text = text; known.url = url; if (web(url)) known.told = url; tellList(known); return; }
    if (known) {
      const moved = known.url !== url;
      known.text = text;
      known.url = url;
      if (moved && web(url)) say({ url, was: known.told, kind, list: known.id, film: D.outlastsAdverts(kind, text) || undefined });
      if (moved && web(url)) known.told = url;
      return;
    }
    listCount += 1;
    const id = `${loadId}-${listCount}`;
    const told = web(url) || (url.startsWith('blob:') && url.length < 300) ? url : `mk-list:${id}`;
    lists.set(key, { id, url, told, kind, text });
    let size = 0;
    for (const entry of lists.values()) size += entry.text.length;
    for (const [oldest, entry] of lists) {
      if (lists.size <= MAX_LISTS && size <= MAX_LIST_CHARS) break;
      if (entry.id === id) break;
      size -= entry.text.length;
      lists.delete(oldest);
    }
    tellList(lists.get(key));
  }

  /* A list from an advert server is told of only when it plays longer than an advert, and the list that names it with it. */
  function tellList(list) {
    const { id, told, kind, text } = list;
    if (!web(told) || !D.isAdUrl(told)) { say({ url: told, kind, list: id }); return; }
    if (!D.outlastsAdverts(kind, text)) return;
    const name = new URL(told).pathname.split('/').pop();
    for (const entry of [...lists.values()].filter((other) => other !== list && name && web(other.told) && D.isAdUrl(other.told) && other.text.includes(name))) say({ url: entry.told, kind: entry.kind, list: entry.id, film: true });
    say({ url: told, kind, list: id, film: true });
  }

  /* A file the page's own code fetched. It waits a moment: when the frame reads lists, its files are parts of them, and a
     player that takes a new address for every part plays no single file. The worker's question ends the wait. */
  function hearFile({ url, mime, bytes, blob, id }, fed) {
    if (!web(url) || typeof mime !== 'string') return;
    if (waiting.size > 60) forgetFiles();
    if (waiting.size > 60) return;
    const shape = url.split('?')[0].replace(/\d+/g, '#');
    const seen = shapes.get(shape) || new Set();
    if (seen.size < 5) seen.add(url);
    if (shapes.size > 200) shapes.delete(shapes.keys().next().value);
    shapes.set(shape, seen);
    const name = fed ? `fed ${id}` : url;
    if (waiting.has(name)) return;
    waiting.set(name, { shape, blob: Boolean(blob), sure: fed || Boolean(blob), stream: { url, kind: 'file', bytes: Number(bytes) || undefined, track: mime.slice(0, 200), fed: fed || Boolean(blob) } });
    setTimeout(() => tellFile(name), FILE_WAIT_MS);
  }

  /* What was told stays known only as long as there is room for it. */
  function forgetFiles() { for (const [name, file] of waiting) if (file.told) waiting.delete(name); }

  function tellFile(name) {
    const file = waiting.get(name);
    if (disposed || !file || file.told) return null;
    file.told = true;
    const one = !(shapes.get(file.shape)?.size > 3);
    /* A file that the page made an address of its own for, beside lists: the app takes it only when a player shows a film of its length. */
    if (lists.size) return file.blob && one ? say({ ...file.stream, unsure: true }) : null;
    if (!one && !file.sure) return null;
    return say(file.stream);
  }

  const tellFiles = () => Promise.all([...waiting.keys()].map(tellFile));

  /* The players outside the page, the one that started last at the end. A page may make a new one for every track: one that came to its end is
     kept, for it may still be saved, until the next one plays. */
  function hearLoose({ id, tag, src, duration, loop, muted, inPage, paused, ended, at, gone }) {
    if (!Number.isInteger(id)) return;
    if (gone) { if (loose.delete(id)) scanSoon(); return; }
    if ((tag !== 'audio' && tag !== 'video') || typeof src !== 'string') return;
    const media = { tag, src: src.length > 2000 ? '' : src, duration: Number(duration), loop: Boolean(loop), muted: Boolean(muted), inPage: Boolean(inPage), paused: Boolean(paused), ended: Boolean(ended), at: Number(at) || 0 };
    const known = loose.get(id);
    if (plays(media) && !(known && plays(known))) loose.delete(id);
    loose.set(id, media);
    /* Told once for each time it starts: two that sound together each speak up again and again. */
    media.counted = Boolean(known?.counted && plays(known) && known.src === media.src);
    if (plays(media) && !media.counted && !media.inPage && D.qualifiesLoose(media)) {
      media.counted = true;
      for (const [other, one] of loose) if (one.ended) loose.delete(other);
      const track = `${id} ${src}`;
      if (lastTrack && lastTrack !== track) send({ type: 'swap', renewed: true, loadId: isTop ? loadId : undefined }, 0);
      lastTrack = track;
    }
    while (loose.size > MAX_LOOSE) loose.delete(([...loose].find(([, one]) => !plays(one)) || [...loose][0])[0]);
    scanSoon();
  }

  function hear(message) {
    if (disposed || !message || typeof message !== 'object') return;
    if (message.t === 'list') hearList(message);
    else if (message.t === 'file') hearFile(message, false);
    else if (message.t === 'fed') hearFile(message, true);
    else if (message.t === 'parts') { const file = waiting.get(`fed ${message.id}`); if (file && !file.told) file.told = true; }
    else if (message.t === 'loose') hearLoose(message);
    else if (message.t === 'shadow') { plainHosts = true; setTimeout(() => { if (!disposed) { refreshShadowRoots(); scan(); } }, 200); }
    else if (message.t === 'worker' && !workerTold) { workerTold = true; send({ type: 'worker' }, 0); }
  }

  window.addEventListener('mk-ear', (event) => {
    const port = event.ports?.[0];
    if (!port) return;
    port.onmessage = ({ data }) => hear(data);
    event.preventDefault(); /* Tells the ear that its port was taken. */
  }, { once: true, signal });
  window.dispatchEvent(new Event('mk-ear-ready'));

  const scanLoop = setInterval(() => {
    if (!document.hidden || !alive()) scan();
    if (isTop) keepHostAttached();
  }, SCAN_MS);

  /* ---- UI state (top frame) ---- */

  let view = { show: false, count: 0, items: null, job: null, offline: false, connection: 'ok', protected: false };
  let actionNote = null;
  let chooseAgain = false;
  let startedAt = 0;
  let hiddenNotice = null;
  let announced = -1;
  let restoreTimer = null;
  let startTimer = null;
  let hiddenTimer = null;
  let choice = { ...DEFAULT_CHOICE };
  let positions = {};
  let hiddenSites = {};
  let forced = false;
  let panelOpen = false;
  let starting = false;
  let startError = null;
  let inspectProtected = null;
  let selectedKey = null;
  let finishedJobId = null;
  let doneTimer = null;
  let tickTimer = null;
  let offlineTimer = null;
  let inspectTimer = null;
  let fadeTimer = null;
  let thumbCanvas = null;
  let panelSignature = '';
  const site = location.hostname;

  let host = null;
  let shadow = null;
  let bubble = null;
  let panel = null;
  let progressRing = null;
  let position = { edge: 'right', t: 0.24 };

  function viewportSize() {
    return { width: document.documentElement.clientWidth || window.innerWidth, height: window.innerHeight };
  }

  function bubbleOrigin() {
    const { width, height } = viewportSize();
    const x = position.edge === 'left' ? EDGE : width - BUBBLE - EDGE;
    const room = Math.max(0, height - BUBBLE - 2 * EDGE);
    return { x, y: EDGE + room * position.t };
  }

  function placeBubble() {
    if (!bubble) return;
    const { x, y } = bubbleOrigin();
    bubble.style.left = `${x}px`;
    bubble.style.top = `${y}px`;
    placePanel();
  }

  /* The panel opens toward the middle of the screen and never leaves it. */
  function placePanel() {
    if (!panel || panel.hidden) return;
    const { width, height } = viewportSize();
    const { x, y } = bubbleOrigin();
    const panelWidth = panel.offsetWidth;
    const panelHeight = panel.offsetHeight;
    const towardRight = x + BUBBLE / 2 < width / 2;
    const left = towardRight ? x + BUBBLE + GAP : x - GAP - panelWidth;
    const lowerHalf = y + BUBBLE / 2 > height / 2;
    const top = lowerHalf ? y + BUBBLE - panelHeight : y;
    panel.style.left = `${Math.max(8, Math.min(left, width - panelWidth - 8))}px`;
    panel.style.top = `${Math.max(8, Math.min(top, height - panelHeight - 8))}px`;
  }

  function showPopover() {
    if (!host?.isConnected) return;
    try {
      if (host.matches(':popover-open')) host.hidePopover();
      host.showPopover();
    } catch { /* The fixed-position fallback from the stylesheet still shows it. */ }
  }

  function keepHostAttached() {
    if (host && !host.isConnected && document.documentElement) {
      document.documentElement.append(host);
      showPopover();
    }
    /* In fullscreen the host lives inside the fullscreen element; a page that wiped it must not leave the bubble inert. */
    if (host && host.parentNode !== hostParent()) followFullscreen();
  }

  /* Chrome makes everything outside the fullscreen element inert: the bubble would still paint
     in the top layer but could not be clicked. So the host moves inside that element. A bare
     <video> can't render children, which is what forwardInertClick is for. An <iframe> can't
     either and its clicks never reach this document, so the bubble is hidden until fullscreen ends. */
  function hostParent() {
    const element = document.fullscreenElement;
    const canHold = element && !(element instanceof HTMLMediaElement) && element.localName !== 'iframe';
    return canHold ? element : document.documentElement;
  }

  function frameFullscreen() {
    return document.fullscreenElement?.localName === 'iframe';
  }

  function followFullscreen() {
    if (!host) return;
    if (frameFullscreen()) host.style.setProperty('display', 'none', 'important');
    else host.style.removeProperty('display');
    const parent = hostParent();
    if (host.parentNode !== parent) parent.append(host);
    showPopover();
    placeBubble();
  }

  function within(node, x, y) {
    if (!node || node.hidden) return false;
    const box = node.getBoundingClientRect();
    return x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
  }

  function controlAt(x, y) {
    if (within(panel, x, y)) return [...panel.querySelectorAll('button:not(:disabled), a')].find((node) => within(node, x, y)) || panel;
    return within(bubble, x, y) ? bubble : null;
  }

  /* Over a fullscreen <video> the host can't be hit, so clicks are mapped to controls by position. */
  function forwardInertClick(event) {
    if (!event.isTrusted) return;
    if (!host || !document.fullscreenElement || document.fullscreenElement.contains(host)) return;
    const target = controlAt(event.clientX, event.clientY);
    if (!target) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.type === 'click') target.click();
  }

  function ensureUi() {
    if (host || !document.documentElement) return;
    for (const stale of document.querySelectorAll(`[${HOST_MARK}]`)) stale.remove();
    host = document.createElement('div');
    host.setAttribute(HOST_MARK, '');
    host.setAttribute('popover', 'manual');
    shadow = host.attachShadow({ mode: 'closed' });
    applyStyles(shadow);
    bubble = h('button', { class: 'bubble', type: 'button', 'data-k': 'bubble', hidden: true });
    panel = h('section', { class: 'panel', id: 'mk-panel', role: 'dialog', 'aria-label': t('panel.label'), tabindex: '-1', 'data-k': 'panel', hidden: true });
    shadow.append(bubble, panel);
    hostParent().append(host);
    if (frameFullscreen()) host.style.setProperty('display', 'none', 'important');
    showPopover();
    wireBubble();
    placeBubble();
    new ResizeObserver(() => placePanel()).observe(panel);
  }

  /* ---- Bubble ---- */

  function bubbleWanted() {
    if (hiddenNotice) return false;
    if (forced) return true;
    if (view.job || starting || startError) return true;
    return view.show && !hiddenSites[site];
  }

  function jobMode(job) {
    if (!job) return null;
    /* The app could not stop this job's tool (Cancel, Pause or Stop): its sentence (restart the app) is shown as a failure. */
    if (D.stopFailed(job)) return 'failed';
    if (job.status === 'done') return 'done';
    if (job.status === 'error' || job.status === 'interrupted') return 'failed';
    return job.live ? 'recording' : 'working';
  }

  /* A lost app outranks a download that looks alive: the numbers on screen would be frozen. */
  function currentMode() {
    if (hiddenNotice) return 'hidden';
    if (startError) return 'failed';
    const mode = jobMode(view.job);
    if (view.offline && (!mode || mode === 'working' || mode === 'recording')) return 'offline';
    if (mode) return mode;
    if (starting) return 'working';
    if (view.offline) return 'offline';
    if (view.protected || inspectProtected || view.inspectError?.code === 'protected') return 'protected';
    return 'ready';
  }

  function elapsedOf(job) {
    return Number.isFinite(job?.elapsed) ? job.elapsed : 0;
  }

  function renderBubble() {
    if (!bubble) return;
    const wanted = bubbleWanted();
    bubble.hidden = !wanted;
    if (!wanted) return;
    const mode = currentMode();
    const job = view.job;
    const key = `${mode}|${view.count > 1 && mode === 'ready' ? view.count : ''}`;
    if (bubble.dataset.mode !== key) {
      bubble.dataset.mode = key;
      bubble.className = `bubble ${mode === 'ready' ? '' : mode}`.trim();
      bubble.replaceChildren();
      progressRing = null;
      if (mode === 'working') {
        progressRing = ring();
        bubble.append(progressRing.svg, h('span', { class: 'percent', 'data-k': 'percent' }));
      } else if (mode === 'recording') {
        bubble.append(h('span', { class: 'recording-mark' }, h('span', { class: 'dot' }), h('span', { class: 'time', 'data-k': 'bubble-time' })));
      } else {
        bubble.append(icon({ done: 'check', failed: 'alert', protected: 'lock', offline: 'power' }[mode] || 'download', 24));
        if (mode === 'ready' && view.count > 1) bubble.append(h('span', { class: 'count' }, String(view.count)));
      }
    }
    if (mode === 'working') {
      const value = job?.progress || 0;
      const measured = job && value > 0 && job.status !== 'queued' && job.status !== 'waiting';
      progressRing.set(measured ? value / 100 : null);
      shadow.querySelector('[data-k="percent"]').textContent = measured ? String(Math.floor(value)) : '';
      if (!measured && !bubble.querySelector('[data-k="percent"] svg')) shadow.querySelector('[data-k="percent"]').append(icon('download', 20));
    }
    if (mode === 'recording') {
      const clock = D.formatClock(elapsedOf(job));
      const time = shadow.querySelector('[data-k="bubble-time"]');
      time.textContent = clock;
      time.classList.toggle('long', clock.length > 5);
    }
    const label = mode === 'offline' && view.connection !== 'ok' && view.connection !== 'offline' ? t(`bubble.${view.connection}`) : t(`bubble.${mode}`);
    bubble.setAttribute('aria-label', label);
    bubble.setAttribute('aria-haspopup', 'dialog');
    bubble.setAttribute('aria-controls', 'mk-panel');
    bubble.setAttribute('aria-expanded', String(panelOpen));
    bubble.title = label;
    if (mode !== 'ready') bubble.classList.remove('faded');
  }

  /* Settings are shared by every tab: read the stored value just before writing, and change one key
     of it, so two tabs never erase each other's choice. */
  async function updateStored(name, change) {
    try {
      const stored = await chrome.storage.local.get(name);
      await chrome.storage.local.set({ [name]: change(stored[name]) });
    } catch { /* The extension was reloaded under this page. */ }
  }

  function savePosition() {
    positions[site] = position;
    updateStored('positions', (all) => ({ ...all, [site]: position }));
  }

  function wireBubble() {
    let press = null;
    let suppressClick = false;
    bubble.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      const box = bubble.getBoundingClientRect();
      press = { id: event.pointerId, x: event.clientX, y: event.clientY, dx: event.clientX - box.left, dy: event.clientY - box.top, dragging: false };
      bubble.setPointerCapture(event.pointerId);
    });
    bubble.addEventListener('pointermove', (event) => {
      if (!press || event.pointerId !== press.id) return;
      if (!press.dragging) {
        if (Math.hypot(event.clientX - press.x, event.clientY - press.y) < DRAG_PX) return;
        press.dragging = true;
        bubble.classList.add('dragging');
        closePanel();
      }
      const { width, height } = viewportSize();
      bubble.style.left = `${Math.max(0, Math.min(event.clientX - press.dx, width - BUBBLE))}px`;
      bubble.style.top = `${Math.max(0, Math.min(event.clientY - press.dy, height - BUBBLE))}px`;
    });
    const finish = (event) => {
      if (!press || event.pointerId !== press.id) return;
      const wasDragging = press.dragging;
      press = null;
      if (!wasDragging) return;
      suppressClick = true;
      setTimeout(() => { suppressClick = false; }, 0);
      bubble.classList.remove('dragging');
      /* Left or right only: the bottom edge is where players keep their controls. */
      const { width, height } = viewportSize();
      const box = bubble.getBoundingClientRect();
      const room = Math.max(1, height - BUBBLE - 2 * EDGE);
      position = {
        edge: box.left + BUBBLE / 2 < width / 2 ? 'left' : 'right',
        t: Math.max(0, Math.min(1, (box.top - EDGE) / room))
      };
      placeBubble();
      savePosition();
    };
    bubble.addEventListener('pointerup', finish);
    bubble.addEventListener('pointercancel', finish);
    bubble.addEventListener('click', () => {
      if (suppressClick) return;
      if (panelOpen) closePanel(); else openPanel();
    });
  }

  /* The bubble fades off the picture when the mouse stops and video is playing. */
  function anyPlaying() {
    return mediaElements().some((element) => !element.paused && !element.ended);
  }

  function wake() {
    if (!bubble) return;
    bubble.classList.remove('faded');
    clearTimeout(fadeTimer);
    fadeTimer = setTimeout(() => {
      if (!panelOpen && currentMode() === 'ready' && !bubble.matches(':hover') && anyPlaying()) bubble.classList.add('faded');
    }, FADE_MS);
  }

  /* ---- Panel ---- */

  function selectedItem() {
    const items = view.items || [];
    return items.find((item) => item.key === selectedKey) || items[0] || null;
  }

  function pageTitle() {
    const rule = D.pageRule(location.href);
    const meta = document.querySelector('meta[property="og:title"]')?.content;
    return D.cleanTitle(document.title, rule?.site || '') || meta || location.hostname;
  }

  function mainVideo() {
    const list = mediaElements().filter((element) => element.localName === 'video' && element.getBoundingClientRect().width >= 200);
    return list.sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0] || null;
  }

  function thumbnailUrl() {
    const rule = D.pageRule(location.href);
    if (rule?.thumbnail) return rule.thumbnail;
    const poster = mainVideo()?.poster;
    if (poster) return poster;
    const video = mainVideo();
    if (video && video.readyState >= 2) return null;
    return document.querySelector('meta[property="og:image"]')?.content || null;
  }

  /* With no image to point at, the picture on screen is the thumbnail. */
  function grabFrame() {
    const video = mainVideo();
    if (!video || video.readyState < 2 || !video.videoWidth) return null;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 144;
      canvas.height = 88;
      const scale = Math.max(144 / video.videoWidth, 88 / video.videoHeight);
      const width = video.videoWidth * scale;
      const height = video.videoHeight * scale;
      canvas.getContext('2d').drawImage(video, (144 - width) / 2, (88 - height) / 2, width, height);
      return canvas;
    } catch { return null; }
  }

  function thumbNode() {
    const item = selectedItem();
    const job = view.job;
    const url = item?.thumbnail || job?.thumbnail || thumbnailUrl();
    const frame = h('div', { class: 'thumb' }, icon('film', 20));
    if (url) {
      const image = h('img', { src: url, alt: '', referrerpolicy: 'no-referrer', onerror: (event) => event.target.remove() });
      frame.append(image);
    } else if (thumbCanvas) {
      frame.append(thumbCanvas);
    }
    return frame;
  }

  function shownTitle() {
    return view.job?.title || selectedItem()?.title || pageTitle();
  }

  /* A raw address is no name for a site: show it only when nothing better is known. */
  function siteLabel(item) {
    const name = item?.site || D.siteName(location.href);
    return /^[\d.:]+$|^\[|^localhost$/i.test(name) ? '' : name;
  }

  function headNode() {
    const item = selectedItem();
    const parts = [siteLabel(item)];
    if (item?.isLive) parts.push(t('meta.live'));
    else if (Number.isFinite(item?.duration) && item.duration > 0) parts.push(D.formatClock(item.duration));
    return h('div', { class: 'head' },
      thumbNode(),
      h('div', { class: 'grow' },
        h('div', { class: 'title', dir: 'auto', title: shownTitle(), 'data-k': 'title' }, shownTitle()),
        h('div', { class: 'meta', 'data-k': 'meta' }, parts.filter(Boolean).join(' · '))),
      h('button', { class: 'icon-button', type: 'button', 'aria-label': t('panel.close'), 'data-k': 'close', onclick: () => { closePanel(); bubble.focus({ preventScroll: true }); } }, icon('close', 16)));
  }

  function setChoice(change) {
    choice = { ...choice, ...change };
    updateStored('choice', (stored) => ({ ...DEFAULT_CHOICE, ...stored, ...change }));
    renderPanel();
  }

  function formatButton(format, name, kind, iconName, disabled) {
    return h('button', { class: 'format', type: 'button', 'aria-pressed': String(activeFormat() === format), 'data-k': `format-${format}`, disabled, onclick: () => setChoice({ format }) },
      icon(iconName, 16), h('span', null, name), h('small', null, kind), h('span', { class: 'tick' }, icon('check', 14)));
  }

  function activeFormat(item = selectedItem()) {
    if (!item && audioOnly) return 'mp3';
    if (item && !item.hasVideo) return 'mp3';
    if (item && !item.hasAudio) return 'mp4';
    return choice.format;
  }

  function qualityNode() {
    const item = selectedItem();
    if (activeFormat() === 'mp3') {
      return h('div', { class: 'qualities', role: 'group', 'aria-label': t('quality.audio') }, BITRATES.map((bitrate) => h('button', {
        class: 'chip', type: 'button', 'aria-pressed': String(choice.bitrate === bitrate), 'data-k': `bitrate-${bitrate}`, onclick: () => setChoice({ bitrate })
      }, t('quality.kbps', { value: bitrate }))));
    }
    if (!item) {
      /* The wide row is a plain label of what Download will do, not a choice, so it is no toggle. */
      const waiting = !view.inspectError && !view.offline;
      return h('div', { class: 'qualities', role: 'group', 'aria-label': t('quality.video') },
        h('div', { class: 'chip wide', 'data-k': 'default-quality' }, t('quality.best', { height: choice.quality }), h('small', null, t('format.mp4'))),
        waiting && h('p', { class: 'inline-note checking', role: 'status', 'data-k': 'checking' }, t('checking')));
    }
    const picked = D.pickHeight(choice.quality, item.heights);
    const heights = [...(item.heights || [])].sort((a, b) => b - a);
    return h('div', { class: 'qualities', role: 'group', 'aria-label': t('quality.video') }, heights.map((height) => h('button', {
      class: 'chip', type: 'button', 'aria-pressed': String(height === picked), 'data-k': `quality-${height}`, onclick: () => setChoice({ quality: height })
    }, t('quality.height', { value: height }), h('small', null, D.formatBytes(item.sizes?.[height])))));
  }

  function moreNode() {
    const items = view.items || [];
    if (items.length < 2) return null;
    const current = selectedItem();
    return h('div', { class: 'more' }, h('h2', null, t('more.title', { count: items.length })), h('div', { class: 'rows' }, items.map((item) => h('button', {
      class: 'row', type: 'button', 'aria-pressed': String(item.key === current?.key), 'data-k': `item-${item.key}`,
      onclick: () => { selectedKey = item.key; renderPanel(); }
    }, h('b', { dir: 'auto' }, item.title), h('small', null, [item.site, item.isLive ? t('meta.live') : item.duration ? D.formatClock(item.duration) : ''].filter(Boolean).join(' · '))))));
  }

  /* A stale copy of the plugin cannot fix itself; say so where it will be seen. */
  function staleNode() {
    return view.stale ? h('p', { class: 'inline-note', role: 'status', 'data-k': 'stale' }, t('stale.note')) : null;
  }

  function footerNode() {
    return h('div', { class: 'footer' },
      h('button', { type: 'button', 'data-k': 'hide', onclick: hideHere }, rawAddress() ? t('footer.hide.here') : t('footer.hide', { site: hostLabel() })),
      h('button', { type: 'button', 'data-k': 'open-app', onclick: () => send({ type: 'show-app' }) }, t('footer.open')));
  }

  function readyNodes() {
    const item = selectedItem();
    const live = Boolean(item?.isLive);
    const error = view.inspectError;
    if (error?.code === 'unsupported') {
      return [
        h('div', { class: 'note quiet' }, icon('film', 20), h('div', null, h('strong', null, t('nothing.title')), h('p', { 'data-k': 'inspect-note' }, error.error || t('nothing.body')))),
        footerNode()
      ];
    }
    const nodes = [];
    if (!live) nodes.push(h('div', { class: 'formats', role: 'group', 'aria-label': t('format.label') },
      formatButton('mp4', t('format.mp4'), t('format.video'), 'video', item && !item.hasVideo),
      formatButton('mp3', t('format.mp3'), t('format.audio'), 'music', item && !item.hasAudio)));
    nodes.push(qualityNode());
    if (error) {
      nodes.push(h('p', { class: 'inline-note', 'data-k': 'inspect-note' }, error.error || t('inspect.failed')));
    }
    if (chooseAgain) nodes.push(h('p', { class: 'inline-note', role: 'alert', 'data-k': 'choose' }, t('start.choose')));
    nodes.push(h('button', { class: 'primary', type: 'button', 'data-k': 'download', onclick: download },
      icon(live ? 'video' : 'download', 18), live ? t('action.record') : activeFormat() === 'mp3' ? t('action.download.mp3') : t('action.download')));
    nodes.push(moreNode(), staleNode(), footerNode());
    return nodes;
  }

  function noteNode() {
    return actionNote ? h('p', { class: 'inline-note', role: 'alert', 'data-k': 'action-note' }, actionNote) : null;
  }

  /* Numbers from the app win; its own strings are shown as they are when the numbers are absent. */
  function detailsText(job) {
    const speed = D.formatSpeed(job?.speedBps) || job?.speed;
    const left = D.formatEta(job?.etaSeconds, S.currentLang());
    return [speed, left ? t('eta.left', { eta: left }) : job?.eta && t('eta.left', { eta: job.eta })].filter(Boolean).join(' · ');
  }

  function workingNodes() {
    const job = view.job;
    const measured = job && job.progress > 0;
    const paused = job?.status === 'paused';
    const label = t(`status.${job?.status || 'starting'}`);
    const details = detailsText(job);
    const fill = h('span', { 'data-k': 'track-fill' });
    if (measured) fill.style.width = `${job.progress}%`;
    const track = h('div', { class: `track ${measured ? '' : 'waiting'}`.trim(), role: 'progressbar', 'aria-label': t('progress.label'), 'aria-valuemin': '0', 'aria-valuemax': '100', 'data-k': 'track' }, fill);
    if (measured) track.setAttribute('aria-valuenow', String(Math.floor(job.progress)));
    return [
      h('div', { class: 'status' },
        h('div', { class: 'status-line' }, h('span', { 'data-k': 'status-label' }, label), h('span', { class: 'value', 'data-k': 'status-value' }, measured ? `${Math.floor(job.progress)}%` : '')),
        track,
        h('div', { class: 'status-sub' }, h('span', { 'data-k': 'status-details' }, details),
          paused && h('button', { class: 'text-button', type: 'button', 'data-k': 'resume', onclick: () => action('retry') }, t('action.resume')),
          h('button', { class: 'text-button', type: 'button', 'data-k': 'cancel', disabled: !job, onclick: () => action('cancel') }, t('action.cancel')))),
      h('span', { class: 'sr', role: 'status', 'aria-live': 'polite', 'data-k': 'live' }),
      noteNode()
    ];
  }

  function recordingNodes() {
    const job = view.job;
    const stopping = job?.status === 'converting';
    return [
      h('div', { class: 'recording-line' }, h('span', { class: 'dot' }), h('span', { 'data-k': 'rec-time' }, D.formatClock(elapsedOf(job))),
        h('small', { 'data-k': 'rec-size' }, D.formatBytes(job?.bytes))),
      h('button', { class: 'primary stop', type: 'button', disabled: stopping, 'data-k': 'stop', onclick: () => action('stop') }, icon('stop', 16), stopping ? t('action.saving') : t('action.stop')),
      noteNode()
    ];
  }

  function doneNodes() {
    const job = view.job;
    return [
      h('div', { class: 'note success', role: 'status' }, icon('check', 20), h('div', null, h('strong', { 'data-k': 'done-title' }, t('done.title')), h('p', null, t('done.body', { folder: view.folder || 'MK Downloader' })))),
      job?.hasFile === false ? null : h('div', { class: 'pair' },
        h('button', { class: 'secondary', type: 'button', 'data-k': 'play', onclick: () => action('play') }, icon('play', 15), t('action.play')),
        h('button', { class: 'secondary', type: 'button', 'data-k': 'reveal', onclick: () => action('reveal') }, icon('folder', 15), t('action.reveal'))),
      noteNode()
    ];
  }

  function failedNodes() {
    const job = view.job;
    /* A recording never re-runs: what was live is gone. Retry only saves an interrupted capture. */
    const recording = job?.live && !startError;
    const salvage = recording && job.status === 'interrupted';
    /* The heading already says "interrupted", so the app's own sentence would only repeat it. */
    const reason = startError || (salvage ? t('failed.interrupted.body') : job?.error) || t('failed.reason');
    return [
      h('div', { class: 'note danger', role: 'alert' }, icon('alert', 20), h('div', null, h('strong', null, salvage ? t('failed.interrupted') : recording ? t('failed.recording') : t('failed.title')), h('p', { 'data-k': 'failed-reason' }, reason))),
      (!recording || salvage) && !D.stopFailed(job) && h('button', { class: 'primary', type: 'button', 'data-k': 'retry', onclick: retry }, icon(salvage ? 'download' : 'retry', 17), salvage ? t('action.salvage') : t('action.retry')),
      noteNode()
    ];
  }

  function protectedNodes() {
    const reason = inspectProtected || view.inspectError?.error || t('protected.body');
    return [
      h('div', { class: 'note quiet' }, icon('lock', 20), h('div', null, h('strong', null, t('protected.title')), h('p', { 'data-k': 'protected-reason' }, reason))),
      footerNode()
    ];
  }

  /* Starting the app is a plain link, so it can fail silently. After a click the button says it is
     trying, and after a few seconds without an answer it says what to do instead. */
  function startPhase() {
    if (!startedAt) return 'idle';
    return Date.now() - startedAt < START_WAIT_MS ? 'starting' : 'failed';
  }

  function onStartClick() {
    /* Wait a beat: the browser must handle the link before this node is replaced. */
    setTimeout(() => {
      startedAt = Date.now();
      clearTimeout(startTimer);
      startTimer = setTimeout(() => renderPanel(), START_WAIT_MS + 100);
      renderPanel();
    }, 50);
  }

  function offlineNodes() {
    const connection = view.connection === 'unverified' || view.connection === 'old-app' ? view.connection : 'offline';
    const working = ACTIVE.has(view.job?.status);
    const title = working && connection === 'offline' ? t('offline.lost.title') : t(`${connection}.title`);
    const body = working && connection === 'offline' ? t('offline.lost.body') : connection === 'offline' ? t('offline.body') : t(`${connection}.body`);
    const phase = startPhase();
    const nodes = [
      h('div', { class: 'note quiet' }, icon('power', 20), h('div', null, h('strong', { 'data-k': 'offline-title' }, title), h('p', { 'data-k': 'offline-body' }, body))),
      noteNode()
    ];
    if (connection === 'offline') {
      if (phase === 'failed') nodes.push(h('p', { class: 'inline-note', role: 'alert', 'data-k': 'start-failed' }, t('offline.startfail')));
      nodes.push(h('a', { class: 'primary', href: 'mkdownloader://open', 'data-k': 'start-app', 'aria-disabled': phase === 'starting' ? 'true' : null, onclick: onStartClick },
        phase === 'starting' ? t('offline.starting') : t('offline.start')));
    }
    nodes.push(staleNode());
    return nodes;
  }

  function hiddenNodes() {
    return [
      h('div', { class: 'note quiet', role: 'status' }, icon('check', 20), h('div', null, h('strong', { 'data-k': 'hidden-title' }, t('hidden.title', { site: hiddenNotice })), h('p', null, t('hidden.body')))),
      h('button', { class: 'secondary', type: 'button', 'data-k': 'close', onclick: () => { closePanel(); } }, t('panel.close'))
    ];
  }

  function signature(mode) {
    const item = selectedItem();
    return JSON.stringify({
      mode, title: shownTitle(), items: view.items?.map((entry) => entry.key), item: item?.key, heights: item?.heights, sizes: item?.sizes, live: item?.isLive,
      choice, error: view.inspectError, startError, thumb: Boolean(thumbCanvas), hasFile: view.job?.hasFile, failed: view.job?.error, code: view.job?.code, status: mode === 'failed' ? view.job?.status : '', stopping: view.job?.status === 'converting' && mode === 'recording',
      paused: mode === 'working' && view.job?.status === 'paused', connection: view.connection, phase: startPhase(), actionNote, chooseAgain, hiddenNotice, stale: view.stale, folder: view.folder,
      lang: S.currentLang(), platform: S.currentPlatform(), waiting: !view.items && !view.inspectError
    });
  }

  /* Ticks only patch text, so focus and scroll stay put while a job runs. */
  function patchProgress(mode) {
    const job = view.job;
    const set = (key, text) => { const node = panel.querySelector(`[data-k="${key}"]`); if (node) { node.textContent = text; isolateIn(node); } };
    if (mode === 'working' && job) {
      const measured = job.progress > 0;
      set('status-label', t(`status.${job.status || 'starting'}`));
      set('status-value', measured ? `${Math.floor(job.progress)}%` : '');
      set('status-details', detailsText(job));
      const track = panel.querySelector('[data-k="track"]');
      track?.classList.toggle('waiting', !measured);
      if (measured) track?.setAttribute('aria-valuenow', String(Math.floor(job.progress))); else track?.removeAttribute('aria-valuenow');
      const fill = panel.querySelector('[data-k="track-fill"]');
      if (fill) fill.style.width = measured ? `${job.progress}%` : '';
      /* A screen reader hears progress every 10 percent, not every tick. */
      const step = measured ? Math.floor(job.progress / 10) * 10 : -1;
      if (step !== announced && step >= 0) { announced = step; set('live', `${step}%`); }
      const cancel = panel.querySelector('[data-k="cancel"]');
      if (cancel) cancel.disabled = false;
    }
    if (mode === 'recording' && job) {
      set('rec-time', D.formatClock(elapsedOf(job)));
      set('rec-size', D.formatBytes(job.bytes));
    }
  }

  /* The panel, and everything it draws, reads in the app's language and direction. */
  function applyDirection() {
    const rtl = S.isRtl();
    panel.setAttribute('lang', rtl ? 'ar' : 'en');
    panel.setAttribute('dir', rtl ? 'rtl' : 'ltr');
  }

  function renderPanel() {
    if (!panel) return;
    applyDirection();
    panel.hidden = !panelOpen;
    if (!panelOpen) return;
    const mode = currentMode();
    const next = signature(mode);
    if (next === panelSignature) { patchProgress(mode); return; }
    panelSignature = next;
    const focused = shadow.activeElement?.dataset?.k;
    const body = { ready: readyNodes, working: workingNodes, recording: recordingNodes, done: doneNodes, failed: failedNodes, protected: protectedNodes, offline: offlineNodes, hidden: hiddenNodes }[mode]();
    panel.replaceChildren(...[mode === 'hidden' ? null : headNode(), ...body].filter(Boolean));
    isolateIn(panel);
    if (focused) panel.querySelector(`[data-k="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    placePanel();
  }

  function render() {
    if (bubbleWanted()) ensureUi();
    renderBubble();
    renderPanel();
    syncTimers();
  }

  async function openPanel() {
    ensureUi();
    panelOpen = true;
    panelSignature = '';
    /* A protected frame reads back black, so it keeps the placeholder. */
    thumbCanvas = thumbnailUrl() || view.protected ? null : grabFrame();
    render();
    panel.querySelector('[data-k="download"], [data-k="stop"], [data-k="retry"], [data-k="start-app"]')?.focus({ preventScroll: true });
    if (view.protected || view.job) return;
    const reply = await call({ type: 'inspect' });
    if (reply === null) { view.inspectError = { code: 'failed', error: t('inspect.failed') }; render(); }
  }

  function closePanel() {
    if (!panelOpen) return;
    panelOpen = false;
    clearTimeout(hiddenTimer);
    hiddenNotice = null;
    actionNote = null;
    chooseAgain = false;
    const mode = jobMode(view.job);
    if (mode === 'done' || mode === 'failed') send({ type: 'clear-job' });
    if (startError) startError = null;
    if (forced && !view.show) forced = false;
    render();
    wake();
  }

  /* The site is hidden at once; the panel stays a few seconds to say how to bring it back. */
  function hostLabel() {
    return location.hostname.replace(/^www\./, '');
  }

  /* A number or "localhost" says nothing to a person; those pages get "this site". */
  function rawAddress() {
    return /^[\d.:]+$|^\[|^localhost$/i.test(location.hostname);
  }

  function hideHere() {
    hiddenSites[site] = true;
    updateStored('hiddenSites', (all) => ({ ...all, [site]: true }));
    forced = false;
    hiddenNotice = rawAddress() ? t('hidden.here') : hostLabel();
    panelSignature = '';
    render();
    hiddenTimer = setTimeout(closePanel, HIDDEN_NOTE_MS);
  }

  /* Toolbar: brings the bubble back and opens the panel; a second press puts it away. */
  function toggle() {
    if (panelOpen) { closePanel(); return; }
    if (hiddenSites[site]) {
      delete hiddenSites[site];
      updateStored('hiddenSites', (all) => { const rest = { ...all }; delete rest[site]; return rest; });
    }
    forced = true;
    openPanel();
  }

  async function download() {
    updateStored('choice', (stored) => ({ ...DEFAULT_CHOICE, ...stored, ...choice }));
    chooseAgain = false;
    requestItem(selectedItem());
    await startRequest();
  }

  let lastRequest = null;
  let lastItem = null;

  function requestItem(item) {
    const live = Boolean(item?.isLive);
    const format = live ? (item && !item.hasVideo ? 'mp3' : 'mp4') : activeFormat(item);
    const quality = format === 'mp3' ? choice.bitrate : item ? D.pickHeight(choice.quality, item.heights) : choice.quality;
    lastItem = item;
    lastRequest = { url: item?.url, ref: item?.ref, title: item?.title || pageTitle(), thumbnail: item?.thumbnail || thumbnailUrl() || undefined, format, quality, live, playlistIndex: item?.playlistIndex };
  }

  /* The app has to read the page first, or once more. Its answer: the item to save, nothing when the person has to choose, or what went wrong. */
  async function checkFirst(request) {
    /* A check that ends with nothing at all was dropped, for the player has another film now: the page is read again, a few times at most. */
    for (let round = 0; round < MAX_CHECKS && lastRequest === request && !disposed; round += 1) {
      let reply = await call({ type: 'inspect' });
      while (reply?.ok && !reply.done && lastRequest === request && !disposed) {
        await new Promise((resolve) => setTimeout(resolve, TICK_MS));
        reply = await call({ type: 'inspect-poll' });
      }
      if (!reply?.ok) return { reply };
      if (!reply.items) continue;
      if (lastRequest === request) view = { ...view, items: reply.items };
      if (reply.items.length) return { item: D.sameItem(reply.items, lastItem, location.href) };
      break;
    }
    return { reply: { ok: false, code: 'failed', error: t('start.failed') } };
  }

  async function startRequest() {
    let request = lastRequest;
    starting = true;
    startError = null;
    render();
    let reply = await call({ type: 'download', request });
    if (reply?.code === 'check-again' && lastRequest === request) {
      const found = await checkFirst(request);
      if (lastRequest === request) {
        if (found.item) { requestItem(found.item); request = lastRequest; reply = await call({ type: 'download', request }); }
        else if (found.reply !== undefined) reply = found.reply;
        else { chooseAgain = true; reply = { ok: true }; }
      }
    }
    /* Another page stands here now. */
    if (lastRequest !== request) return;
    starting = false;
    if (reply?.code === 'protected') inspectProtected = reply.error;
    else if (reply && !reply.ok && DOWN.has(reply.code)) view = { ...view, offline: true, connection: reply.code };
    else if (reply && !reply.ok) startError = reply.error || t('start.failed');
    else if (!reply) startError = t('start.lost');
    render();
  }

  async function retry() {
    if (startError || !view.job) {
      /* The page may have been checked again since: what it shows now is what the app knows. A link saved from the menu is no film of the page. */
      const ofPage = lastItem || (lastRequest && !lastRequest.url);
      const item = ofPage && view.items?.length ? D.sameItem(view.items, lastItem, location.href) : null;
      if (item) requestItem(item);
      await startRequest();
      return;
    }
    await action('retry');
  }

  /* A click that could not reach the app must say so, not do nothing. */
  async function action(name) {
    const reply = await send({ type: 'job', action: name });
    actionNote = null;
    if (reply && !reply.ok && DOWN.has(reply.code)) {
      view = { ...view, offline: true, connection: reply.code };
      actionNote = t(name === 'cancel' ? 'cancel.offline' : name === 'stop' ? 'stop.offline' : 'action.offline');
    } else if (reply && !reply.ok && reply.code === 'busy') {
      actionNote = reply.error;
    } else if (reply && !reply.ok) {
      startError = reply.error;
    }
    render();
  }

  /* Polling runs only while this tab has an active job. Driving it from here, not from the
     worker, means a killed worker just wakes on the next tick. A lost app is looked for less often. */
  function syncTimers() {
    const active = ACTIVE.has(view.job?.status);
    if (active && !tickTimer) {
      tickTimer = setTimeout(async () => {
        const next = await send({ type: 'tick' }, 0);
        tickTimer = null;
        if (next) applyView(next); else syncTimers();
      }, view.offline ? OFFLINE_TICK_MS : TICK_MS);
    }
    /* A page that loaded before the app was up still wants its running download picked up. */
    if (view.restorePending && view.show && !view.job && !restoreTimer) {
      restoreTimer = setTimeout(async () => {
        const next = await send({ type: 'restore' }, 0);
        restoreTimer = null;
        if (next) applyView(next); else syncTimers();
      }, RESTORE_MS);
    }
    if (view.inspecting && !inspectTimer) {
      inspectTimer = setTimeout(async () => {
        await send({ type: 'inspect-poll' }, 1);
        inspectTimer = null;
        syncTimers();
      }, TICK_MS);
    }
    const waiting = panelOpen && currentMode() === 'offline';
    if (waiting && !offlineTimer) {
      offlineTimer = setTimeout(async () => {
        await send({ type: 'ping-app' }, 0);
        offlineTimer = null;
        syncTimers();
      }, OFFLINE_RETRY_MS);
    }
    const done = view.job?.status === 'done' ? view.job.jobId : null;
    if (done && done !== finishedJobId) {
      finishedJobId = done;
      clearTimeout(doneTimer);
      doneTimer = setTimeout(() => { if (!panelOpen && view.job?.jobId === done) send({ type: 'clear-job' }); }, DONE_MS);
    }
  }

  function applyView(next) {
    const wasOffline = view.offline;
    const knewOne = Boolean(view.items || view.inspecting || view.inspectError);
    S.setContext({ lang: next.lang, platform: next.platform });
    view = next;
    if (!next.offline) { actionNote = null; startedAt = 0; }
    /* The quality list is gone (the app came back, or the player swapped its video), or the check that was to bring it, or its bad news: ask again. */
    if ((wasOffline || knewOne) && !next.offline && panelOpen && !next.items && !next.job && !next.inspecting && !next.inspectError) call({ type: 'inspect' });
    render();
  }

  function resetPage(next) {
    panelOpen = false;
    forced = false;
    starting = false;
    startError = null;
    actionNote = null;
    chooseAgain = false;
    startedAt = 0;
    hiddenNotice = null;
    announced = -1;
    inspectProtected = null;
    selectedKey = null;
    thumbCanvas = null;
    panelSignature = '';
    lastRequest = null;
    lastItem = null;
    view = next || { show: false, count: 0, items: null, job: null, offline: false, connection: 'ok', protected: false };
    render();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    stop.abort();
    clearInterval(scanLoop);
    clearInterval(keepTimer);
    for (const timer of [scanSoonTimer, doneTimer, tickTimer, offlineTimer, inspectTimer, fadeTimer, restoreTimer, startTimer, hiddenTimer]) clearTimeout(timer);
    host?.remove();
    host = bubble = panel = shadow = null;
    try { chrome.runtime.onMessage.removeListener(onMessage); } catch { /* Context is gone. */ }
    if (globalThis.__mkContent === api) delete globalThis.__mkContent;
  }

  function onMessage(message, _sender, sendResponse) {
    if (disposed) return;
    switch (message.type) {
      /* Answering lets the worker tell a live frame from a gone one (a silent listener rejects). */
      case 'mk:ping': tellFiles().then(() => sendResponse(true), () => sendResponse(true)); return true;
      case 'mk:scan': scan(true); sendResponse(true); break;
      case 'mk:view': if (isTop) applyView(message.view); break;
      case 'mk:reset':
        lastReport = '';
        scans = 0;
        /* The worker has forgotten the last page's films: what is read again on this one is told again. */
        for (const list of lists.values()) list.left = true;
        forgetFiles();
        /* What rests outside the page belongs to the last one. What plays is kept: the page may have begun its next track just before it
           changed its address, and nothing would tell of it again. */
        for (const [id, media] of loose) if (!plays(media)) loose.delete(id);
        if (isTop) resetPage(message.view);
        scan(true);
        setTimeout(() => scan(true), 700);
        break;
      /* The words of the lists this frame has read, asked for only when the person opens the panel. */
      case 'mk:lists': sendResponse(Object.fromEntries([...lists.values()].filter((entry) => message.ids?.includes(entry.id)).map((entry) => [entry.id, entry.text]))); break;
      case 'mk:toggle': if (isTop) toggle(); break;
      case 'mk:started':
        if (isTop && !message.result?.ok && !DOWN.has(message.result?.code)) {
          startError = message.result?.error || t('start.failed');
          lastRequest = message.request || null;
          lastItem = null;
          render();
        }
        break;
      default:
    }
  }

  const api = { dispose };
  globalThis.__mkContent = api;
  chrome.runtime.onMessage.addListener(onMessage);

  /* ---- Boot ---- */

  async function bootTop() {
    /* The worker learns of the new page first, before anything slower, so streams sniffed from
       here on belong to it. */
    const booting = send({ type: 'boot', pageUrl: location.href, loadId });
    const stored = await chrome.storage.local.get(['choice', 'positions', 'hiddenSites']).catch(() => ({}));
    choice = { ...DEFAULT_CHOICE, ...stored.choice };
    positions = stored.positions || {};
    hiddenSites = stored.hiddenSites || {};
    position = positions[site] || position;
    const first = await booting;
    if (first) applyView(first);
    /* Another tab's changes arrive here, so hiding a site in one tab does not undo another's. */
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || disposed) return;
      if (changes.hiddenSites) hiddenSites = changes.hiddenSites.newValue || {};
      if (changes.choice) choice = { ...DEFAULT_CHOICE, ...changes.choice.newValue };
      if (changes.hiddenSites) render();
    });
    /* Boot clears the frame list, and a fast page may have reported before it landed. */
    lastReport = '';
    scan(true);
    window.addEventListener('resize', placeBubble, { signal, passive: true });
    window.addEventListener('pointermove', wake, { signal, passive: true, capture: true });
    document.addEventListener('fullscreenchange', followFullscreen, { signal });
    for (const name of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
      window.addEventListener(name, forwardInertClick, { signal, capture: true });
    }
    /* A page script can fake these events; only the person's own keys and clicks count. */
    window.addEventListener('keydown', (event) => {
      if (!event.isTrusted) return;
      if (event.key === 'Escape' && panelOpen) {
        event.stopPropagation();
        closePanel();
        bubble?.focus({ preventScroll: true });
      }
    }, { signal, capture: true });
    window.addEventListener('pointerdown', (event) => {
      if (!event.isTrusted) return;
      if (panelOpen && !event.composedPath().includes(host)) closePanel();
    }, { signal, capture: true });
  }

  if (isTop) bootTop();
  const firstScans = () => { scan(isTop); setTimeout(() => scan(), 800); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', firstScans, { once: true, signal });
  else firstScans();
})();
