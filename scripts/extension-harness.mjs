/* Shared parts for tests of the extension: a local media site, Playwright's own Chromium in a
   temp profile, and access to the closed shadow root over CDP so that the shipped code needs
   no test hooks. It never touches a real browser profile. */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

export const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const extensionDir = path.join(repo, 'extension');
export const proofDir = path.join(repo, '.cache', 'extension');

/* Tests use their own port, so they can never reach a real MK Downloader running on this PC. */
export const BRIDGE_PORT = 47713;

/* MK_FAKE_LANG=ar makes the fake app answer hello in Arabic (see extension-fake-bridge.mjs). */
export const LANG = process.env.MK_FAKE_LANG === 'ar' ? 'ar' : 'en';
export const app = (english, arabic) => (LANG === 'ar' ? arabic : english);

/* The extension's own wording for the language under test, read from the shipped table. */
await import('../extension/lib/strings.js');
const strings = globalThis.MKStrings;
export function says(key, values, lang = LANG) {
  strings.setContext({ lang, platform: 'win' });
  return strings.t(key, values);
}

/* One pairing key per run. The extension copy gets it as pairing.json, and the fake bridge
   (which is started in the same process) reads the same file through MK_FAKE_KEY_FILE, the way
   the real app and the real extension folder share one. */
export function pairingKeyFile() {
  if (!process.env.MK_FAKE_KEY_FILE) {
    const file = path.join(scratchDir('key'), 'pairing.json');
    fs.writeFileSync(file, JSON.stringify({ v: 1, key: crypto.randomBytes(32).toString('hex') }));
    process.env.MK_FAKE_KEY_FILE = file;
  }
  return process.env.MK_FAKE_KEY_FILE;
}

pairingKeyFile();

/* Counts how often the worker's request listeners run, without touching the shipped code. */
const COUNT_CALLS = `globalThis.__sniffCalls = 0;
for (const name of ['onSendHeaders', 'onHeadersReceived']) {
  const event = chrome.webRequest[name];
  const add = event.addListener.bind(event);
  event.addListener = (listener, ...rest) => add((...args) => { globalThis.__sniffCalls += 1; return listener(...args); }, ...rest);
}
`;

/* The extension under test: a temp copy whose only changes are the port list and the pairing key.
   `sourceDir` lets a test run an older copy of the extension, for before-and-after numbers. */
export function testCopy({ sourceDir = extensionDir, countCalls = false } = {}) {
  const copy = scratchDir('extension');
  fs.cpSync(sourceDir, copy, { recursive: true });
  const worker = path.join(copy, 'background.js');
  const source = fs.readFileSync(worker, 'utf8');
  const patched = source.replace(/const PORTS = \[[^\]]*\];/, `const PORTS = [${BRIDGE_PORT}];`);
  if (patched === source) throw new Error('Port list not found in background.js');
  fs.writeFileSync(worker, countCalls ? COUNT_CALLS + patched : patched);
  fs.copyFileSync(pairingKeyFile(), path.join(copy, 'pairing.json'));
  return copy;
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* The default wait is generous: a slow machine must not fail a step that is not about speed. Steps about speed pass their own limit. */
export async function until(check, what, timeoutMs = 20000) {
  const started = Date.now();
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() - started > timeoutMs) throw new Error(`Timed out waiting for ${what}`);
    await sleep(100);
  }
}

export function scratchDir(name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `mk-ext-${name}-`));
}

/* A stand-in clip: soft moving colour with a little grain, so it is over 1 MB like real video. */
export function makeClip(dir) {
  const file = path.join(dir, 'clip.webm');
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'gradients=s=1280x720:d=14:speed=0.03:c0=0x1b3a6b:c1=0xc8553d:c2=0xe9b44c:nb_colors=3:r=24',
    '-vf', 'format=yuv420p,noise=alls=14:allf=t', '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-b:v', '1800k', file]);
  return file;
}

function shell(title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><style>
  :root{color-scheme:light dark}body{margin:0;font:15px/1.5 system-ui,sans-serif;background:#f4f4f5;color:#18181b}
  @media (prefers-color-scheme:dark){body{background:#0f1115;color:#e4e4e7}}
  header{padding:14px 28px;font-weight:700}main{padding:0 28px 28px;max-width:800px}video{display:block;width:760px;max-width:100%;aspect-ratio:16/9;background:#000;border-radius:10px}
  h1{font-size:20px;margin:14px 0 4px}p{margin:0;opacity:.7}.hero{position:fixed;inset:0;width:100%;height:100%;object-fit:cover;z-index:-1;border-radius:0}
  </style></head><body><header>Northwind Video</header><main>${body}</main></body></html>`;
}

const PAGES = {
  '/plain.html': shell('Sintel trailer - Northwind Video', `<video id="v" controls muted autoplay src="/media/clip.webm"></video><h1>Sintel trailer</h1><p>Plain video element.</p>`),
  '/second.html': shell('Another film - Northwind Video', `<video id="v" controls muted src="/media/clip.webm?2"></video><h1>Another film</h1>`),
  '/hls.html': shell('Live from the harbour - Northwind Video', `<video id="v" controls muted autoplay></video><h1>HLS page</h1><script>
    (async()=>{await fetch('/hls/master.m3u8');await fetch('/hls/720.m3u8');await fetch('/hls/seg0.ts');
    const blob=await (await fetch('/media/clip.webm')).blob();v.src=URL.createObjectURL(blob);})();</script>`),
  '/decorative.html': shell('Northwind: we move things', `<video class="hero" muted loop autoplay playsinline src="/media/clip.webm"></video><h1 style="color:#fff">Landing page</h1><p style="color:#fff">A decorative background loop.</p>`),
  '/drm.html': shell('Locked film - Northwind Video', `<video id="v" controls muted src="/media/clip.webm"></video><h1>Locked film</h1><script>
    navigator.requestMediaKeySystemAccess('org.w3.clearkey',[{initDataTypes:['webm'],videoCapabilities:[{contentType:'video/webm; codecs="vp9"'}]}])
    .then(a=>a.createMediaKeys()).then(k=>v.setMediaKeys(k)).then(()=>document.title='Locked film ready');</script>`),
  '/spa.html': shell('First video - Northwind Video', `<video id="v" controls muted src="/media/clip.webm"></video><h1>SPA page</h1>`),
  '/player.html': shell('Custom player - Northwind Video', `<div id="box" style="width:760px"><video id="v" muted autoplay style="width:100%;height:100%" src="/media/clip.webm"></video></div><h1>Custom player</h1>`),
  '/swap.html': shell('Autoplay next - Northwind Video', `<video id="v" controls muted autoplay src="/media/clip.webm"></video><h1>Autoplay page</h1><p>The next video replaces this one without the address changing.</p>`),
  '/chatter.html': shell('Busy feed - Northwind Video', `<h1>A busy feed</h1><script>
    let sent = 0; const tick = () => { if (sent >= 300) return; for (let n = 0; n < 5 && sent < 300; n += 1, sent += 1) fetch('/api/feed?cursor=' + sent).catch(() => {}); setTimeout(tick, 1000); }; tick();</script>`),
  '/blobframe.html': shell('Blob player', `<video id="v" controls muted autoplay></video><script>(async()=>{const blob=await (await fetch('/media/data')).blob();v.src=URL.createObjectURL(blob);})();</script>`),
  '/embed.html': shell('Blog post with a player - Northwind Blog', `<h1>A blog post</h1><iframe id="f" src="/plain.html" style="width:760px;height:430px;border:0"></iframe><p>The player lives in an embedded frame.</p>`),
  '/nothing.html': shell('Just text', `<h1>No media here</h1>`)
};

export function startSite(clip, port = 47700) {
  const media = fs.readFileSync(clip);
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (PAGES[url.pathname]) { res.writeHead(200, { 'Content-Type': 'text/html' }).end(PAGES[url.pathname]); return; }
    if (url.pathname.endsWith('.m3u8')) { res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' }).end('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1800000\n720.m3u8\n'); return; }
    if (url.pathname.endsWith('.ts')) { res.writeHead(200, { 'Content-Type': 'video/mp2t' }).end(Buffer.alloc(2_000_000)); return; }
    if (url.pathname.startsWith('/api/')) { res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}'); return; }
    if (url.pathname.startsWith('/media/')) {
      const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
      if (range) {
        const start = Number(range[1]);
        const end = range[2] ? Number(range[2]) : media.length - 1;
        res.writeHead(206, { 'Content-Type': 'video/webm', 'Cache-Control': 'no-store', 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${media.length}`, 'Content-Length': end - start + 1 });
        res.end(media.subarray(start, end + 1));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'video/webm', 'Cache-Control': 'no-store', 'Accept-Ranges': 'bytes', 'Content-Length': media.length }).end(media);
      return;
    }
    res.writeHead(404).end();
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({
    url: (page) => `http://127.0.0.1:${port}${page}`,
    close: () => new Promise((done) => { server.closeAllConnections(); server.close(() => done()); })
  })));
}

export async function launch({ sourceDir, countCalls = false, viewport = { width: 1180, height: 720 } } = {}) {
  const profile = scratchDir('profile');
  const extension = testCopy({ sourceDir, countCalls });
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless: true, viewport,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--autoplay-policy=no-user-gesture-required']
  });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 15000 });
  /* The install hook re-injects the content scripts into open tabs; let it finish before a page loads. */
  await sleep(1500);
  return {
    context, worker,
    currentWorker: () => context.serviceWorkers().at(-1),
    async close() {
      await context.close();
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
      fs.rmSync(extension, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    }
  };
}

/* Runs fn(root, arg) against the closed shadow root of the bubble. Null when there is no UI. */
export async function inShadow(page, fn, arg) {
  const cdp = await page.context().newCDPSession(page);
  try {
    const { root } = await cdp.send('DOM.getDocument', { depth: 2, pierce: true });
    const hostId = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '[data-mk-downloader]' }).then((reply) => reply.nodeId).catch(() => 0);
    if (!hostId) return null;
    const { node: host } = await cdp.send('DOM.describeNode', { nodeId: hostId, depth: 1, pierce: true });
    if (!host?.shadowRoots?.length) return null;
    const { object } = await cdp.send('DOM.resolveNode', { backendNodeId: host.shadowRoots[0].backendNodeId });
    const result = await cdp.send('Runtime.callFunctionOn', {
      objectId: object.objectId, returnByValue: true, arguments: [{ value: arg ?? null }],
      functionDeclaration: `function (arg) { return (${fn}).call(null, this, arg); }`
    });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || 'shadow eval failed');
    return result.result.value;
  } finally {
    await cdp.detach().catch(() => {});
  }
}

export function inspectUi(page) {
  return inShadow(page, (root) => {
    const bubble = root.querySelector('[data-k="bubble"]');
    const panel = root.querySelector('[data-k="panel"]');
    const box = (node) => { const r = node.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; };
    return {
      bubble: bubble.hidden ? null : { box: box(bubble), mode: bubble.className, label: bubble.getAttribute('aria-label'), text: bubble.textContent },
      panel: panel.hidden ? null : { box: box(panel), text: panel.innerText, keys: [...panel.querySelectorAll('[data-k]')].map((node) => node.dataset.k) }
    };
  });
}

export async function hasBubble(page) {
  const ui = await inspectUi(page);
  return ui?.bubble || null;
}

export async function press(page, key) {
  const box = await inShadow(page, (root, k) => {
    const node = root.querySelector(`[data-k="${k}"]`);
    if (!node) return null;
    const r = node.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, key);
  if (!box) throw new Error(`No control ${key}`);
  await page.mouse.move(box.x, box.y);
  await page.mouse.click(box.x, box.y);
}

export function tabState(worker) {
  return worker.evaluate(async () => chrome.storage.session.get(null));
}

export function badge(worker, pageUrl) {
  return worker.evaluate(async (url) => {
    const [tab] = await chrome.tabs.query({ url });
    return tab ? chrome.action.getBadgeText({ tabId: tab.id }) : null;
  }, pageUrl);
}
