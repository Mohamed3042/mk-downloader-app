import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

/* The parts of the extension as they are shipped, in stand-ins for the browser: just enough of a page to hold the panel, and of Chrome to hold the worker. */
const file = (name: string) => fs.readFileSync(new URL(`../extension/${name}`, import.meta.url), 'utf8');
export const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
export const PAGE = 'https://page.test/watch';

class Element_ extends EventTarget {
  children: any[] = []; attributes: Record<string, string> = {}; style: any = { setProperty() {}, removeProperty() {} }; dataset: any; hidden = false; isConnected = true; text = '';
  classList = { add() {}, remove() {}, toggle() {} };
  constructor(readonly localName = 'div') { super(); this.dataset = new Proxy({}, { get: (_, name) => this.attributes[`data-${String(name)}`], set: (_, name, value) => { this.attributes[`data-${String(name)}`] = String(value); return true; } }); }
  setAttribute(name: string, value: any) { this.attributes[name] = String(value); }
  getAttribute(name: string) { return this.attributes[name] ?? null; }
  removeAttribute(name: string) { delete this.attributes[name]; }
  append(...nodes: any[]) { this.children.push(...nodes.filter(node => node !== null && node !== undefined)); }
  replaceChildren(...nodes: any[]) { this.children = nodes; }
  get textContent(): string { return this.text || this.children.map(child => typeof child === 'string' ? child : child.textContent).join(''); }
  set textContent(value: string) { this.text = value; }
  all(): Element_[] { return this.children.filter(child => child instanceof Element_).flatMap(child => [child, ...child.all()]); }
  querySelectorAll(wanted: string) { const keys = [...wanted.matchAll(/data-k="([^"]+)"/g)].map(match => match[1]); return this.all().filter(node => keys.includes(node.attributes['data-k'])); }
  querySelector(wanted: string) { return this.querySelectorAll(wanted)[0] ?? null; }
  attachShadow() { const inside = new Element_('shadow'); this.append(inside); return inside; }
  getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
  matches() { return false; } remove() {} focus() {} showPopover() {} hidePopover() {} contains() { return false; }
}

/** The real content script (extension/content.js) in one frame of a page. `answer` stands for the worker. */
export async function frame(options: { url?: string; base?: string; opened?: string; openedPolicy?: string; policy?: string; answer?: (message: any) => any } = {}) {
  const url = options.url ?? PAGE, isTop = url === PAGE && !options.base, said: any[] = [], root = new Element_('html');
  let hear: any, listen: any;
  const documentOf = (address: string, base: string, policy = options.policy) => Object.assign(new EventTarget(), {
    baseURI: base, documentElement: root, readyState: 'complete', title: 'Film', hidden: false, fullscreenElement: null, getElementsByTagName: () => [], createElement: (name: string) => new Element_(name), createElementNS: (_: string, name: string) => new Element_(name),
    querySelectorAll: () => [], querySelector: (wanted: string) => /referrer/.test(wanted) && policy ? { content: policy } : null, location: { href: address }
  });
  const scope: any = Object.assign(new EventTarget(), {
    document: documentOf(url, options.base ?? url), location: { href: url, hostname: 'page.test' }, innerWidth: 1280, innerHeight: 720, HTMLMediaElement: class {}, MediaStream: class {}, ResizeObserver: class { observe() {} }, CSS: { escape: String },
    URL, URLSearchParams, AbortController, AbortSignal, Event, EventTarget, WeakRef, setTimeout, clearTimeout, setInterval: (run: any, ms: number) => { const timer = setInterval(run, ms); timer.unref(); return timer; }, clearInterval, console, Intl, TextEncoder,
    chrome: {
      runtime: { id: 'x', connect: () => ({ onDisconnect: { addListener() {} }, postMessage() {}, disconnect() {} }), onMessage: { addListener: (listener: any) => { listen = listener; }, removeListener() {} }, sendMessage: async (message: any) => { said.push(JSON.parse(JSON.stringify(message))); return await options.answer?.(message) ?? null; } },
      storage: { local: { get: async () => ({}), set: async () => {} }, onChanged: { addListener() {} } }
    }
  });
  scope.globalThis = scope.window = scope;
  scope.top = isTop ? scope : options.opened === undefined ? Object.defineProperty({}, 'document', { get() { throw new Error('Blocked a frame'); } }) : { document: documentOf(options.opened, options.opened, options.openedPolicy) };
  scope.parent = scope.top;
  const context = vm.createContext(scope);
  for (const name of ['lib/detect.js', 'lib/strings.js', 'lib/ui.js']) vm.runInContext(file(name), context, { filename: name });
  scope.MKUI = { ...scope.MKUI, applyStyles() {}, isolateIn() {}, icon: () => new Element_('svg'), ring: () => ({ svg: new Element_('svg'), set() {} }) };
  vm.runInContext(file('content.js'), context, { filename: 'content.js' });
  const port: any = {};
  hear = Object.assign(new Event('mk-ear', { cancelable: true }), { ports: [port] });
  scope.dispatchEvent(hear);
  const ear = (message: any) => port.onmessage({ data: message });
  await wait(20);
  return {
    said, ear, tell: (message: any) => listen(message, {}, () => {}), stop: () => scope.__mkContent.dispose(),
    /** What the last report says of the players. */
    players: async () => { await wait(180); return said.filter(message => message.type === 'report').at(-1)?.elements ?? []; },
    click: (key: string) => { const node = root.querySelector(`[data-k="${key}"]`); assert.ok(node, `${key} is shown`); node.dispatchEvent(new Event('click')); }, shown: (key: string) => root.querySelector(`[data-k="${key}"]`)?.textContent
  };
}

/** The real extension worker (extension/background.js) with stand-ins for Chrome and for the app. */
export async function worker(options: { toTab?: (message: any) => any; answer: (path: string, body: any) => any; frames?: Record<number, Record<string, string>>; cookies?: (url: string) => any[] }) {
  const on: Record<string, any[]> = {}, asked: { path: string; body: any }[] = [], jars: string[] = [];
  const event = (name: string) => ({ addListener: (listener: any) => { (on[name] ??= []).push(listener); }, removeListener() {} });
  const tab = { id: 1, url: PAGE, title: 'Film' };
  const store = { get: async () => ({}), set: async () => {}, remove: async () => {} };
  const chrome = {
    runtime: { getManifest: () => ({ version: '3.1.1' }), getURL: (name: string) => name, onInstalled: event('installed'), onConnect: event('connect'), onMessage: event('message') },
    storage: { session: store, local: store, onChanged: event('changed') },
    action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {}, setBadgeTextColor: async () => {}, onClicked: event('clicked') },
    tabs: { sendMessage: async (_id: number, message: any, where: any) => message.type === 'mk:lists' ? Object.fromEntries(message.ids.map((id: string) => [id, options.frames?.[where.frameId]?.[id]])) : (await options.toTab?.(message), true), get: async () => tab, query: async () => [], onUpdated: event('updated'), onRemoved: event('removed') },
    webRequest: { onSendHeaders: event('sent'), onHeadersReceived: event('got') },
    contextMenus: { onClicked: event('menu'), removeAll() {}, create() {}, update() {} }, scripting: {}, cookies: { getAll: async ({ url }: any) => { jars.push(url); return options.cookies?.(url) ?? []; } }
  };
  const scope: any = { chrome, navigator: { userAgent: 'Test', userAgentData: { brands: [] } }, crypto, TextEncoder, TextDecoder, AbortSignal, URL, URLSearchParams, Blob, setTimeout, clearTimeout, setInterval, clearInterval, console, Intl, fetch: async () => { throw new TypeError('Failed to fetch'); } };
  scope.globalThis = scope;
  const context = vm.createContext(scope);
  scope.importScripts = (...names: string[]) => names.forEach(name => vm.runInContext(file(name), context, { filename: name }));
  scope.answer = async (path: string, body: any) => { const plain = JSON.parse(JSON.stringify(body)); asked.push({ path, body: plain }); return options.answer(path, plain); };
  vm.runInContext(file('background.js').replace('const reply = await client.call(path, body, timeoutMs);', 'const reply = await answer(path, body);'), context, { filename: 'background.js' });
  const say = (message: any, frameId = 0) => new Promise<any>(resolve => on.message[0](message, { tab, frameId }, resolve));
  let number = 0;
  /** A request that the browser itself saw. */
  const request = async (url: string, headers: Record<string, string> = {}, { status = 200, answered = {}, ...extra }: any = {}) => {
    const details = { requestId: String(number += 1), tabId: 1, frameId: 0, type: 'xmlhttprequest', method: 'GET', url, ...extra };
    const list = (from: Record<string, string>) => Object.entries(from).map(([name, value]) => ({ name, value }));
    // The third listener hears what the first two do not, on a page with a worker of its own.
    const at = on.sent.length > 2 && !/\.m3u8/.test(url) ? 2 : 0;
    on.sent[at]({ ...details, requestHeaders: list(headers) });
    on.got[at]({ ...details, statusCode: status, responseHeaders: list({ 'content-type': 'application/vnd.apple.mpegurl', ...answered }) });
    await new Promise(resolve => setTimeout(resolve, 5));
  };
  const heard = (stream: any, frameId = 0) => say({ type: 'heard', ...(frameId ? {} : { pageUrl: PAGE, loadId: 'l' }), stream: { kind: 'hls', referer: PAGE, ...stream } }, frameId);
  await say({ type: 'boot', pageUrl: PAGE, loadId: 'l' });
  return { say, request, heard, asked, jars, inspect: () => say({ type: 'inspect' }) };
}

/** Both together over a stand-in for the app: `app` answers a call of the bridge after `lag` ms, a frame after `ping`. */
export async function whole(app: (path: string, body: any) => any, { lag = 5, ping = 0 } = {}) {
  let page: Awaited<ReturnType<typeof frame>> | undefined;
  const plain = (value: any) => JSON.parse(JSON.stringify(value ?? null));
  const behind = await worker({ toTab: message => message.type === 'mk:ping' ? wait(ping) : page?.tell(plain(message)), answer: async (path, body) => { await wait(lag); return await app(path, body); } });
  page = await frame({ answer: async message => plain(await behind.say(message)) });
  const loadId = page.said.find(message => message.type === 'boot').loadId;
  return { ...page, asked: behind.asked, hear: (stream: any) => behind.say({ type: 'heard', pageUrl: PAGE, loadId, stream: { kind: 'hls', referer: PAGE, ...stream } }), tellWorker: (message: any) => behind.say({ loadId, ...message }) };
}
