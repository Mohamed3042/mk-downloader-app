import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

/* The page ear (extension/ear.js) in a stand-in page: Node's own Response, Blob and streams, and small stubs for what
   Node has not. It runs before the page's scripts do, as in the browser. Real players are in the bench (bench/run.mjs). */
const said: any[] = [];
/* The content script beside it takes the port when it is offered. */
const page = { listening: [] as { type: string; listener: any; once?: boolean }[], handed: 0, taken: true };
const from = new WeakMap<object, string>();
const G = globalThis as any;
const native = { text: Response.prototype.text };
Object.defineProperty(Response.prototype, 'url', { configurable: true, get() { return from.get(this) ?? ''; } });
class Request_ extends EventTarget {
  answer: any = {};
  get responseURL() { return this.answer.url ?? ''; }
  get responseType() { return this.answer.type ?? ''; }
  get responseText() { if (this.answer.type) throw new Error('not text'); return this.answer.body; }
  get response() { return this.answer.body; }
  get status() { return this.answer.status ?? 200; }
  getResponseHeader(name: string) { return this.answer.headers?.[name] ?? null; }
  send() { return undefined; }
}
class Node_ extends EventTarget { get isConnected() { return (this as any).inPage === true; } }
class Element_ extends Node_ { localName = 'div'; attachShadow() { return {}; } }
class Media_ extends Element_ { currentSrc = ''; src = ''; duration = NaN; loop = false; muted = false; volume = 1; readyState = 0; play() { return Promise.resolve(); } }
class Buffer_ { appendBuffer(data: any) { if (data === 'full') throw new Error('QuotaExceededError'); } }
class Source_ { addSourceBuffer(_mime: string) { return new Buffer_(); } }
Object.assign(G, {
  window: G, location: { origin: 'https://page.test' }, XMLHttpRequest: Request_, Node: Node_, Element: Element_, HTMLMediaElement: Media_, SourceBuffer: Buffer_, MediaSource: Source_,
  MessageChannel: class { port1 = { postMessage: (message: any) => { said.push(message); } }; port2 = {}; },
  addEventListener(type: string, listener: any, options: any) { page.listening.push({ type, listener, once: options?.once }); }, dispatchEvent() { page.handed += 1; return !page.taken; },
});
G.MessageEvent = class { constructor(readonly type: string) {} };
/* Every step of a test comes long after the last one. */
let clock = 0;
performance.now = () => clock;
vm.runInThisContext(fs.readFileSync(new URL('../extension/ear.js', import.meta.url), 'utf8'), { filename: 'ear.js' });

const HLS = '#EXTM3U\n#EXTINF:4,\npart-1\n#EXT-X-ENDLIST\n';
const DASH = '<?xml version="1.0"?>\n<!-- made by a packager -->\n<MPD type="static"></MPD>';
const answer = (url: string, body: any, headers: any = {}) => { const response = new Response(body, { headers }); from.set(response, url); return response; };
const bytes = (start: string, size: number, at = 0) => { const all = new Uint8Array(size); for (let i = 0; i < start.length; i += 1) all[at + i] = start.charCodeAt(i); return all; };
const heard = async (act: () => any) => { said.length = 0; clock += 1e7; const result = await act(); await new Promise(resolve => setTimeout(resolve, 20)); return { result, said: [...said] }; };
const list = (url: string, text = HLS, kind = 'hls') => ({ t: 'list', kind, url, text });

test('a list is known by its words, whatever its address and type say, in every way a page can read an answer', async () => {
  const url = 'https://cdn.test/api/v1/p?id=7';
  assert.deepEqual((await heard(() => answer(url, HLS, { 'content-type': 'image/png' }).text())).said, [list(url)]);
  assert.deepEqual((await heard(() => answer(url, HLS).arrayBuffer())).said, [list(url)]);
  assert.deepEqual((await heard(() => answer(url, HLS).blob())).said, [list(url)]);
  assert.deepEqual((await heard(() => answer(url, `\uFEFF${DASH}`).arrayBuffer())).said.map(({ kind, t }) => [t, kind]), [['list', 'dash']]);
  const piecewise = await heard(async () => { const reader = answer(url, new Blob([HLS.slice(0, 20), HLS.slice(20)]).stream()).body!.getReader(); let size = 0; for (;;) { const { done, value } = await reader.read(); if (done) return size; size += value.byteLength; } });
  assert.deepEqual([piecewise.result, piecewise.said], [HLS.length, [list(url)]]);
});

test('lists read with XMLHttpRequest are heard; a refusal page is not', async () => {
  const ask = (body: any, extra: any = {}) => heard(() => { const request = new Request_(); request.answer = { url: 'https://cdn.test/x', body, ...extra }; request.send(); request.dispatchEvent(new Event('load')); });
  assert.deepEqual((await ask(DASH)).said, [list('https://cdn.test/x', DASH, 'dash')]);
  assert.deepEqual((await ask(new TextEncoder().encode(HLS).buffer, { type: 'arraybuffer' })).said, [list('https://cdn.test/x')]);
  assert.deepEqual((await ask(HLS, { status: 403 })).said, []);
  assert.deepEqual((await ask({ hls: '#EXTM3U' }, { type: 'json' })).said, []);
});

test('ordinary answers are not told of', async () => {
  for (const text of ['<!doctype html><p>#EXTM3U</p>', '{"list":"#EXTM3U"}', 'see #EXTM3U for lists', '<rss><MPD/></rss>', '']) assert.deepEqual((await heard(() => answer('https://page.test/x', text).text())).said, [], text);
  for (const part of [bytes('styp', 90_000, 4), bytes('moof', 90_000, 4), bytes('G', 90_000), bytes('\x89PNG', 90_000), bytes('ftyp', 9_000, 4)]) assert.deepEqual((await heard(() => answer('https://cdn.test/part', part).arrayBuffer())).said, []);
});

test('a whole film the page fetched itself is told of with its full size', async () => {
  const told = await heard(() => answer('https://cdn.test/f', bytes('ftyp', 70_000, 4), { 'content-range': 'bytes 0-69999/9000000' }).arrayBuffer());
  assert.deepEqual(told.said, [{ t: 'file', url: 'https://cdn.test/f', mime: 'video/mp4', bytes: 9_000_000 }]);
  const blob = await heard(async () => URL.createObjectURL(await answer('https://cdn.test/g', bytes('\x1a\x45\xdf\xa3', 90_000)).blob()));
  assert.deepEqual(blob.said, [{ t: 'file', url: 'https://cdn.test/g', mime: 'video/webm', bytes: 90_000, blob: blob.result }]);
});

test('a list the page put together itself is heard with its words', async () => {
  const told = await heard(() => URL.createObjectURL(new Blob([HLS])));
  assert.deepEqual(told.said, [list(told.result)]);
});

test('a buffer filled from one address is a file, from many it is a stream', async () => {
  const feed = async (urls: string[]) => (await heard(async () => {
    const buffer = new Source_().addSourceBuffer('video/mp4; codecs="avc1.4d401f"');
    for (const url of urls) buffer.appendBuffer(new Uint8Array(await answer(url, bytes('moof', 5000, 4), { 'content-range': 'bytes 0-4999/80000' }).arrayBuffer()));
  })).said.map(({ t, url, bytes: size }) => [t, url, size]);
  assert.deepEqual(await feed(['https://cdn.test/v', 'https://cdn.test/v', 'https://cdn.test/v']), [['fed', 'https://cdn.test/v', 80_000]]);
  assert.deepEqual((await feed(['https://cdn.test/1', 'https://cdn.test/2', 'https://cdn.test/3'])).map(([t]) => t), ['fed', 'parts']);
});

const player = (extra: any = {}) => Object.assign(new Media_() as any, { inPage: false, localName: 'audio', src: 'https://cdn.test/song', duration: 200, readyState: 4, paused: false, ended: false, currentTime: 0 }, extra);
test('a player outside the page is told of, one in the page is left to the page scan', async () => {
  assert.deepEqual((await heard(() => player().play())).said, [{ t: 'loose', id: 1, tag: 'audio', src: 'https://cdn.test/song', duration: 200, loop: false, muted: false, inPage: false, paused: false, ended: false, at: 0 }]);
  assert.deepEqual((await heard(() => player({ inPage: true }).play())).said, []);
});
test('it is told of again when it rests, ends or is emptied, and the hundredth of a page like the first', async () => {
  const one = player();
  const { said: told } = await heard(async () => {
    await one.play();
    for (const [name, state] of [['pause', { paused: true, currentTime: 9 }], ['play', { paused: false }], ['playing', {}], ['pause', { paused: true, currentTime: 200, ended: true }], ['ended', {}], ['emptied', { duration: NaN }]] as [string, any][]) { Object.assign(one, state); one.dispatchEvent(new Event(name)); }
  });
  assert.deepEqual(told.map(({ paused, ended, at, gone }) => gone ? 'gone' : [paused, ended, at]), [[false, false, 0], [true, false, 9], [false, false, 9], [true, true, 200], [true, true, 200], 'gone']);
  let last: any;
  for (let count = 0; count < 100; count += 1) last = await heard(() => player().play());
  assert.equal(last.said.length, 1);
  assert.equal((await heard(() => one.play())).said.length, 0, 'it is listened to once only');
});
test('a page full of clicks uses up nothing that its films need', async () => {
  const { said: told } = await heard(async () => {
    for (let count = 0; count < 500; count += 1) { const click = player({ duration: 0.4 }); await click.play(); click.dispatchEvent(new Event('playing')); click.dispatchEvent(new Event('ended')); }
    for (let count = 0; count < 500; count += 1) await player().play();
    await answer('https://cdn.test/film', HLS).text();
  });
  assert.ok(told.filter(({ t }) => t === 'loose').length <= 100);
  assert.ok(told.every(({ duration }) => duration !== 0.4), 'a click is never told of');
  assert.equal(told.at(-1).url, 'https://cdn.test/film');
});

test('the page gets its own answers back, its own errors, and functions that look like the browser\'s', async () => {
  assert.equal(await answer('https://a.test/', 'hello').text(), 'hello');
  await assert.rejects(async () => { const used = answer('https://a.test/', 'x'); await used.text(); await used.text(); }, TypeError);
  assert.throws(() => new Source_().addSourceBuffer('x').appendBuffer('full'), /QuotaExceeded/);
  assert.equal(Response.prototype.text.name, native.text.name);
  assert.equal(Function.prototype.toString.call(Response.prototype.text).includes('native code'), true);
  const once = answer('https://a.test/', HLS); const promise = once.text();
  assert.equal(Object.getPrototypeOf(promise), Promise.prototype);
  assert.equal(await promise, HLS);
});

test('a page that replaces what the ear uses breaks neither itself nor the ear', async () => {
  const kept = { then: Promise.prototype.then, slice: String.prototype.slice, get: Headers.prototype.get };
  try {
    String.prototype.slice = () => { throw new Error('page'); };
    Headers.prototype.get = () => { throw new Error('page'); };
    const told = await heard(() => answer('https://cdn.test/y', HLS).text());
    assert.deepEqual([told.result, told.said], [HLS, [list('https://cdn.test/y')]]);
  } finally { String.prototype.slice = kept.slice; Headers.prototype.get = kept.get; Promise.prototype.then = kept.then; }
});

test('a page that floods the ear is not listened to for ever', async () => {
  const told = await heard(async () => { for (let i = 0; i < 600; i += 1) await answer(`https://cdn.test/${i}`, HLS).text(); });
  assert.ok(told.said.length <= 400, String(told.said.length));
});

test('a text of comments, or of anything else, is told from a list at once', async () => {
  const start = Date.now();
  for (const text of ['<!---->'.repeat(400), `<?xml version="1.0"?>${'<!-- a -->\n'.repeat(200)}<note>`, '<!--'.repeat(700), ' '.repeat(3000), `<${'a'.repeat(3000)}`]) assert.deepEqual((await heard(() => answer('https://page.test/f', text).text())).said, []);
  assert.ok(Date.now() - start < 1500, `${Date.now() - start} ms`);
  assert.equal((await heard(() => answer('https://page.test/f', `${'<!---->'.repeat(200)}\n<MPD type="static">`).text())).said.length, 1);
});

test('a live list read for hours does not use the ear up, and a page cannot flood it', async () => {
  const flood = await heard(() => Promise.all(Array.from({ length: 600 }, () => answer('https://live.test/l', HLS).text())));
  assert.equal(flood.said.length, 400);
  for (let round = 0; round < 500; round += 1) { clock += 4000; await answer('https://live.test/l', HLS).text(); }
  clock += 4000;
  assert.equal((await heard(() => answer('https://cdn.test/next', HLS).text())).said.at(-1)?.url, 'https://cdn.test/next');
});

test('once its port is taken the ear answers nobody, so a page that asks learns nothing', () => {
  assert.equal(page.handed, 1);
  assert.deepEqual(page.listening.filter(({ type }) => type === 'mk-ear-ready'), []);
});

test('a refusal that the page does not handle still shows as such, and only once', async () => {
  const seen: any[] = [];
  const note = (reason: any) => { seen.push(reason.message); };
  const others = process.listeners('unhandledRejection');
  process.removeAllListeners('unhandledRejection');
  process.on('unhandledRejection', note);
  try {
    const broken = answer('https://cdn.test/broken', new ReadableStream({ start(controller) { controller.error(new Error('cut off')); } }));
    void broken.text();
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.deepEqual(seen, ['cut off']);
  } finally { process.off('unhandledRejection', note); others.forEach(listener => process.on('unhandledRejection', listener as any)); }
});
