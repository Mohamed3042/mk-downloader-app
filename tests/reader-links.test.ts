import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { Engine } from '../electron/engine';
import { connectedPrivate, embedPage, extractFromHtml, idRebuiltEmbed, liveBase, MAX_URL, PROBE_REQUEST_BUDGET, probeReferer, refererFor, runOwnsEvent, sameSite } from '../electron/sniff-rules';

// The page reader: long page addresses, the markup work budget, proxies, info.json format checks,
// ID-rebuilt embeds, the Public Suffix List, the find cap, stale request events, aborts, the ffprobe referer and retries.
const wait = async (ok: () => boolean, limit = 10000) => { const start = Date.now(); while (!ok()) { if (Date.now() - start > limit) throw new Error('Timed out'); await new Promise(resolve => setTimeout(resolve, 10)); } };
const fmt = (extra: any = {}) => ({ vcodec: 'h264', acodec: 'aac', height: 720, ext: 'mp4', ...extra });
const PAGE = 'https://news.example.com/story?id=7#top';
function child() {
  const c: any = new EventEmitter();
  c.stdout = new PassThrough(); c.stderr = new PassThrough();
  c.finish = (code: number, message = '') => { if (c.done) return; c.done = true; if (message) c.stderr.write(message); c.stdout.end(); c.stderr.end(); setTimeout(() => c.emit('close', code), 2); };
  c.kill = () => { c.killed = true; c.finish(1); };
  return c;
}
type Behaviour = (c: any, args: string[]) => void;
function rig(ytdlp: Behaviour, options: any = {}) {
  const runs: { tool: string; args: string[]; child: any }[] = [];
  const stub: any = (file: string, args: string[]) => {
    const tool = path.basename(file).replace(/\.exe$/, '');
    const c = child();
    runs.push({ tool, args, child: c });
    if (tool === 'yt-dlp') ytdlp(c, args);
    else if (tool === 'ffprobe') setTimeout(() => { c.stdout.write(JSON.stringify({ streams: [{ codec_type: 'video', codec_name: 'h264', pix_fmt: 'yuv420p', width: 320, height: 180 }, { codec_type: 'audio', codec_name: 'aac' }], format: { format_name: 'mov,mp4', duration: '10' } })); c.finish(0); }, 0);
    else if (tool === 'ffmpeg') setTimeout(() => { fs.writeFileSync(args[args.length - 1], 'y'.repeat(500)); c.stdout.write('progress=end\n'); c.finish(0); }, 0);
    return c;
  };
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mk-reader-fix3-'));
  const lookups: string[] = [];
  const answers: Record<string, string> = { 'cdn.other.net': '93.184.216.34', 'video.example.com': '93.184.216.35', 'news.example.com': '93.184.216.36', 'www.youtube.com': '142.250.1.1', 'www.facebook.com': '157.240.1.1', ...(options.answers ?? {}) };
  const lookup = options.lookup ?? (async (host: string) => { lookups.push(host); if (!answers[host]) throw new Error('ENOTFOUND'); return [{ address: answers[host] }]; });
  const engine = new Engine({ data: path.join(directory, 'data'), downloads: path.join(directory, 'out'), tools: directory, spawn: stub, lookup, auth: async () => ({ args: ['--cookies', 'jar.txt'], dispose: () => {} }), ...options.engine });
  return { engine, runs, lookups, answers, out: path.join(directory, 'out'), ytdlp: () => runs.filter(r => r.tool === 'yt-dlp') };
}
const json = (value: any) => (c: any) => setTimeout(() => { c.stdout.write(JSON.stringify(value)); c.finish(0); }, 0);
const fail = (message: string) => (c: any) => setTimeout(() => c.finish(1, message), 0);
const target = (args: string[]) => args[args.length - 1];
const argAfter = (args: string[], flag: string) => args[args.indexOf(flag) + 1];
const infoFor = (url: string) => ({ id: url.split('/').pop(), title: 'V', formats: [fmt()] });
/** The page itself is unsupported; every stream reads with `info`; a download writes source.mp4. */
const pageThenStreams = (info: (url: string) => any): Behaviour => (c, args) => {
  if (args.includes('--dump-single-json')) return target(args) === PAGE ? fail('ERROR: Unsupported URL: x')(c) : json(info(target(args)))(c);
  setTimeout(() => { const file = path.join(path.dirname(argAfter(args, '--output')), 'source.mp4'); fs.writeFileSync(file, 'x'.repeat(2000)); c.stdout.write(`FILE:${file}\n`); c.finish(0); }, 0);
};
const done = (engine: Engine) => wait(() => engine.jobs.length > 0 && ['done', 'error'].includes(engine.jobs[0].status));

// ---- long page addresses
test('A: a base or value longer than MAX_URL is never resolved; the live address is used only when short enough', () => {
  const longBase = `https://news.example.com/p?${'x'.repeat(2_000_000)}`;
  assert.deepEqual(extractFromHtml('<video src="a.mp4"></video><video src="https://cdn.other.net/abs.mp4"></video>', longBase).map(f => f.url), ['https://cdn.other.net/abs.mp4']);
  assert.deepEqual(extractFromHtml(`<video src="https://cdn.other.net/${'y'.repeat(MAX_URL)}.mp4"></video>`, PAGE), []);
  // A relative value that makes the result too long is dropped too.
  const edgeBase = `https://news.example.com/${'z'.repeat(MAX_URL - 40)}/`;
  assert.deepEqual(extractFromHtml(`<video src="${'q'.repeat(60)}.mp4"></video>`, edgeBase), []);
  assert.equal(liveBase(longBase, PAGE), PAGE);
  assert.equal(liveBase('https://news.example.com/live', PAGE), 'https://news.example.com/live');
  assert.equal(liveBase('about:blank', PAGE), PAGE);
  assert.equal(refererFor(longBase, 'https://news.example.com/a.mp4'), undefined);
});
test('A: 171K identical and distinct relative sources against a 2 MB base cost well under 500 ms', () => {
  const longBase = `https://news.example.com/p?${'x'.repeat(2_000_000)}`;
  const html = '<source src="a">'.repeat(85_000) + Array.from({ length: 86_000 }, (_, i) => `<source src="a${i}">`).join('');
  const started = performance.now();
  const found = extractFromHtml(html, longBase);
  const ms = performance.now() - started;
  assert.deepEqual(found, []);
  assert.ok(ms < 500, `${ms.toFixed(0)} ms`);
});

// ---- the work budget
test('B: a 3 MB page of 170K+ identical and distinct sources with an 8 KB base finishes well under 500 ms', () => {
  const base = `https://news.example.com/p?${'b'.repeat(8000)}`;
  const parts: string[] = [];
  for (let i = 0; i < 90_000; i++) parts.push('<source src="same.mp4">');
  for (let i = 0; i < 90_000; i++) parts.push(`<source src="v${i}.mp4">`);
  const html = parts.join('');
  assert.ok(html.length > 3_000_000 && html.length < 4_500_000, String(html.length));
  const started = performance.now();
  const found = extractFromHtml(html, base);
  const ms = performance.now() - started;
  assert.ok(found.length <= 320 && found.length >= 300, String(found.length));
  assert.ok(ms < 500, `${ms.toFixed(0)} ms`);
});
test('B: JSON-LD values have their own budget and resolved addresses are not resolved again', () => {
  const many = Array.from({ length: 20_000 }, (_, i) => `https://cdn.other.net/e${i}`);
  const html = `<script type="application/ld+json">${JSON.stringify({ '@type': 'VideoObject', contentUrl: 'https://cdn.other.net/main.mp4', embedUrl: many })}</script>`;
  const started = performance.now();
  const found = extractFromHtml(html, PAGE);
  assert.ok(performance.now() - started < 500);
  assert.deepEqual(found, [{ url: 'https://cdn.other.net/main.mp4', kind: 'media', declared: true }]);
  // The same address as a plain source first and an og:video later still ends declared.
  const both = extractFromHtml('<video src="/v.mp4"></video><meta property="og:video" content="/v.mp4">', PAGE);
  assert.deepEqual(both, [{ url: 'https://news.example.com/v.mp4', kind: 'media', declared: true }]);
});

// ---- the find cap
test('G: declared finds and the first embed past the 300-find cap still get in, up to 320', () => {
  const junk = Array.from({ length: 400 }, (_, i) => `<video src="/junk${i}.mp4"></video>`).join('');
  const html = `${junk}<meta property="og:video" content="https://cdn.other.net/declared.mp4"><iframe src="https://www.youtube.com/embed/a1b2C3d4E5F"></iframe><iframe src="https://www.youtube.com/embed/AAAAAAAAAAA"></iframe>` +
    `<script type="application/ld+json">{"@type":"VideoObject","contentUrl":"https://cdn.other.net/ld.mp4"}</script>`;
  const found = extractFromHtml(html, PAGE);
  assert.ok(found.length <= 320);
  assert.ok(found.some(f => f.url === 'https://cdn.other.net/declared.mp4' && f.declared));
  assert.ok(found.some(f => f.url === 'https://cdn.other.net/ld.mp4' && f.declared));
  assert.deepEqual(found.filter(f => f.kind === 'page').map(f => f.url), ['https://www.youtube.com/watch?v=a1b2C3d4E5F']);
  const flood = Array.from({ length: 400 }, (_, i) => `<meta property="og:video" content="https://cdn.other.net/d${i}.mp4">`).join('');
  assert.equal(extractFromHtml(flood, PAGE).length, 320);
});

// ---- the pure decisions behind the connected-address check and the event gate
test('C: only a DIRECT connection is judged by its address; no proxy answer yet fails closed', () => {
  assert.equal(connectedPrivate('127.0.0.1', 'DIRECT'), true);
  assert.equal(connectedPrivate('127.0.0.1', 'PROXY 127.0.0.1:8888'), false);
  assert.equal(connectedPrivate('192.168.1.10', 'PROXY 192.168.1.10:3128; DIRECT'), false);
  assert.equal(connectedPrivate('127.0.0.1', undefined), true);
  assert.equal(connectedPrivate('93.184.216.34', 'DIRECT'), false);
  assert.equal(connectedPrivate(undefined, 'DIRECT'), false);
});
test('H: an event counts only for a request the run allowed, from its own window or none', () => {
  const allowed = new Set([4, 9]);
  assert.equal(runOwnsEvent({ id: 4, webContentsId: 7 }, allowed, 7), true);
  assert.equal(runOwnsEvent({ id: 9 }, allowed, 7), true);
  assert.equal(runOwnsEvent({ id: 5, webContentsId: 7 }, allowed, 7), false);
  assert.equal(runOwnsEvent({ id: 4, webContentsId: 3 }, allowed, 7), false);
});

// ---- the Public Suffix List
test('F: two sites under one shared suffix are not the same site; real registrable domains still match', () => {
  for (const [a, b] of [['attacker.herokuapp.com', 'victim.herokuapp.com'], ['a.github.io', 'b.github.io'], ['x.blogspot.com', 'y.blogspot.com'], ['d1.cloudfront.net', 'd2.cloudfront.net'],
    ['one.s3.amazonaws.com', 'two.s3.amazonaws.com'], ['p.pages.dev', 'q.pages.dev'], ['herokuapp.com', 'x.herokuapp.com'], ['example.com', 'example.org'], ['1.2.3.4', '1.2.3.5']]) {
    assert.equal(sameSite(`https://${a}/v`, `https://${b}/p`), false, `${a} vs ${b}`);
  }
  for (const [a, b] of [['www.example.co.uk', 'media.example.co.uk'], ['news.example.com', 'cdn.example.com'], ['example.com', 'www.example.com'], ['shop.example.com.au', 'example.com.au'],
    ['a.b.example.co.jp', 'example.co.jp'], ['x.example.github.io', 'example.github.io'], ['1.2.3.4', '1.2.3.4']]) {
    assert.equal(sameSite(`https://${a}/v`, `https://${b}/p`), true, `${a} vs ${b}`);
  }
  // A short ccTLD second level that is a real registrable domain (not a suffix): two hosts under it are one site.
  assert.equal(sameSite('https://a.abc.de/v', 'https://b.abc.de/p'), true);
});

// ---- ID-rebuilt embeds
test('E: the four ID-rebuilt embed forms are recognised; page-chosen and tampered ones are not', () => {
  for (const frame of ['https://www.youtube.com/embed/a1b2C3d4E5F', 'https://www.tiktok.com/embed/v2/7212345678901234567', 'https://www.dailymotion.com/embed/video/x8abc12', 'https://streamable.com/e/abc123']) {
    const page = embedPage(frame);
    assert.ok(page && idRebuiltEmbed(page.url), frame);
  }
  for (const frame of ['https://player.vimeo.com/video/12345', 'https://www.facebook.com/plugins/video.php?href=https%3A%2F%2Fwww.facebook.com%2Fx%2Fvideos%2F1', 'https://players.brightcove.net/1/default_default/index.html?videoId=2', 'https://cdn.jwplayer.com/players/abc', 'https://rumble.com/embed/vabc']) {
    const page = embedPage(frame);
    assert.ok(page && !idRebuiltEmbed(page.url), frame);
  }
  for (const url of ['https://www.youtube.com/watch?v=a1b2C3d4E5F&list=x', 'https://www.youtube.com/watch?v=a1b2C3d4E5F#t', 'http://www.youtube.com/watch?v=a1b2C3d4E5F', 'https://streamable.com/abc/extra', 'https://evil.example/watch?v=a1b2C3d4E5F']) assert.equal(idRebuiltEmbed(url), false, url);
});
test('E + F: an ID-rebuilt embed keeps the saved sign-in; a Facebook embed and an http same-site stream do not', async () => {
  const r = rig(pageThenStreams(infoFor), { answers: { 'news.example.com': '93.184.216.36' } });
  await r.engine.inspectPage({ pageUrl: PAGE, streams: [
    { url: 'http://news.example.com/plain.mp4' },
    { url: 'https://www.youtube.com/watch?v=a1b2C3d4E5F', kind: 'page' },
    { url: 'https://www.facebook.com/x/videos/1', kind: 'page' },
  ], all: true }, { reader: true });
  const read = (url: string) => r.ytdlp().find(run => run.args.includes('--dump-single-json') && target(run.args) === url)!.args;
  assert.ok(read('https://www.youtube.com/watch?v=a1b2C3d4E5F').includes('jar.txt'));
  assert.ok(!read('https://www.facebook.com/x/videos/1').includes('jar.txt'));
  assert.ok(!read('http://news.example.com/plain.mp4').includes('jar.txt'));
  await r.engine.close();
});

// ---- every reader tool launch is checked, retries included
test('K: the browser-like retry of a reader read checks the address again before its yt-dlp run', async () => {
  let reads = 0;
  const r = rig((c, args) => {
    if (!args.includes('--dump-single-json')) return;
    if (target(args) === PAGE) return fail('ERROR: Unsupported URL: x')(c);
    reads++;
    // The first read is refused; meanwhile the name starts answering with a private address.
    r.answers['cdn.other.net'] = '10.0.0.5';
    fail('ERROR: HTTP Error 403: Forbidden')(c);
  });
  await assert.rejects(r.engine.inspectPage({ pageUrl: PAGE, streams: [{ url: 'https://cdn.other.net/a.m3u8' }] }, { reader: true }));
  assert.equal(reads, 1);
  assert.ok(!r.ytdlp().some(run => run.args.includes('--impersonate')));
  assert.equal(r.lookups.filter(host => host === 'cdn.other.net').length, 2);
  await r.engine.close();
});

// ---- aborts are honoured while waiting
test('I: an abort during a reader DNS check ends the check at once and no tool starts', async () => {
  const r = rig(pageThenStreams(infoFor), { lookup: (host: string) => host === 'slow.example.org' ? new Promise(() => {}) : Promise.resolve([{ address: '93.184.216.34' }]) });
  const controller = new AbortController();
  const check = r.engine.inspectPage({ pageUrl: PAGE, streams: [{ url: 'https://slow.example.org/a.m3u8' }] }, { reader: true, signal: controller.signal });
  await wait(() => r.ytdlp().length === 1); // the page read
  await new Promise(resolve => setTimeout(resolve, 30));
  const started = Date.now();
  controller.abort();
  await assert.rejects(check);
  assert.ok(Date.now() - started < 1000);
  assert.ok(!r.ytdlp().some(run => target(run.args).includes('slow.example.org')));
  await r.engine.close();
});
test('I: an abort while the updater is asked ends the check at once', async () => {
  let asked = 0;
  const r = rig((c, args) => fail('ERROR: [x] 1: Unable to extract player response')(c), { engine: { outdated: () => { asked++; return new Promise(() => {}); } } });
  const controller = new AbortController();
  const check = r.engine.inspect('https://cdn.other.net/typed', { signal: controller.signal });
  await wait(() => asked === 1);
  const started = Date.now();
  controller.abort();
  await assert.rejects(check);
  assert.ok(Date.now() - started < 1000);
  assert.equal(r.ytdlp().length, 1);
  await r.engine.close();
});

// ---- the ffprobe referer
test('J: ffprobe of a format on another origin carries only the page origin as referer', async () => {
  const r = rig(pageThenStreams(() => ({ id: 'p', title: 'P', formats: [{ url: 'https://cdn.other.net/x.mp4', ext: 'mp4' }] })));
  await r.engine.inspectPage({ pageUrl: PAGE, streams: [{ url: 'https://news.example.com/v.mp4', referer: PAGE }] }, { reader: true });
  const probe = r.runs.find(run => run.tool === 'ffprobe')!;
  assert.equal(argAfter(probe.args, '-referer'), 'https://news.example.com/');
  assert.equal(argAfter(r.ytdlp().find(run => target(run.args) === 'https://news.example.com/v.mp4')!.args, '--referer'), 'https://news.example.com/story?id=7');
  await r.engine.close();
});
test('J: ffprobe of a direct file on the read address\'s own origin carries the referer yt-dlp sent there (the browser\'s check)', async () => {
  // The extension forwards the Referer Chrome sent: the full page address (an unsafe-url page) to a CDN whose hotlink rule checks
  // the path, and the https page address with an http file. The probe must not be the one request that sends less.
  for (const stream of ['https://cdn.other.net/v.mp4', 'http://cdn.other.net/v.mp4']) {
    const r = rig(pageThenStreams(url => ({ id: 'd', title: 'D', formats: [{ url, ext: 'mp4' }] })));
    await r.engine.inspectPage({ pageUrl: PAGE, streams: [{ url: stream, referer: 'https://news.example.com/story?id=7' }] });
    const probe = r.runs.find(run => run.tool === 'ffprobe')!;
    assert.equal(argAfter(r.ytdlp().find(run => target(run.args) === stream)!.args, '--referer'), 'https://news.example.com/story?id=7', stream);
    assert.equal(argAfter(probe.args, '-referer'), 'https://news.example.com/story?id=7', stream);
    await r.engine.close();
  }
});
test('J: probeReferer: the read\'s referer only for a plain file on the read\'s origin, no fragment, never past the ffprobe budget', () => {
  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
  const file = 'https://cdn.other.net/v.mp4';
  // A plain file on the read's own origin: the page address yt-dlp sent there, without the fragment, http file included.
  assert.equal(probeReferer(PAGE, file, file, true, UA), 'https://news.example.com/story?id=7');
  assert.equal(probeReferer(PAGE, 'http://cdn.other.net/v.mp4', 'http://cdn.other.net/v.mp4', true, UA), 'https://news.example.com/story?id=7');
  // A playlist (its parts can sit on other hosts) or a format on another origin than the read: the referer rule.
  assert.equal(probeReferer(PAGE, 'https://cdn.other.net/master.m3u8', 'https://cdn.other.net/master.m3u8', false, UA), 'https://news.example.com/');
  assert.equal(probeReferer(PAGE, 'https://cdn2.other.net/x.mp4', file, true, UA), 'https://news.example.com/');
  assert.equal(probeReferer(PAGE, 'http://cdn2.other.net/x.mp4', file, true, UA), undefined);
  assert.equal(probeReferer(undefined, file, file, true), undefined);
  // Past the budget (later requests could pass what ffprobe can send): the page origin alone, also on the page's own origin (a reader find).
  const longPage = `https://news.example.com/story?q=${'a'.repeat(4500)}`;
  const longFile = `https://cdn.other.net/v.mp4?sig=${'s'.repeat(1400)}`;
  assert.equal(probeReferer(longPage, longFile, longFile, true, UA), 'https://news.example.com/');
  const ownLong = `https://news.example.com/p?${'x'.repeat(4500)}`;
  assert.equal(probeReferer(ownLong, 'https://news.example.com/v.mp4', 'https://news.example.com/v.mp4', true, UA), 'https://news.example.com/');
  // An http file behind a long https page address: the page origin, as the read sent the whole address there (not nothing).
  assert.equal(probeReferer(longPage, 'http://cdn.other.net/v.mp4', 'http://cdn.other.net/v.mp4', true, UA), 'https://news.example.com/');
  // The budget leaves room for what later requests of the same read add (a seek re-sends cookies, a redirect can be longer):
  // about half of the 8 KB the bundled ffprobe 6.1.1 can send (tests/probe-request.test.ts proves it with the real binary).
  assert.ok(PROBE_REQUEST_BUDGET <= 4000);
  // Right at the budget the full referer still goes; one character over, the origin.
  const base = 'https://news.example.com/s?q=';
  const edge = base + 'b'.repeat(PROBE_REQUEST_BUDGET - file.length - UA.length - base.length);
  assert.equal(probeReferer(edge, file, file, true, UA), edge);
  assert.equal(probeReferer(edge + 'b', file, file, true, UA), 'https://news.example.com/');
});
test('J: the browser check of a direct file behind a long page address probes with the page origin only', async () => {
  const page = `https://news.example.com/story?q=${'a'.repeat(4500)}`;
  const stream = `https://cdn.other.net/v.mp4?sig=${'s'.repeat(1400)}`;
  const r = rig((c, args) => target(args) === page ? fail('ERROR: Unsupported URL: x')(c) : json({ id: 'd', title: 'D', formats: [{ url: target(args), ext: 'mp4', protocol: 'https' }] })(c));
  await r.engine.inspectPage({ pageUrl: page, streams: [{ url: stream, referer: page }] });
  const probe = r.runs.find(run => run.tool === 'ffprobe')!;
  assert.equal(target(probe.args), stream);
  assert.equal(argAfter(r.ytdlp().find(run => target(run.args) === stream)!.args, '--referer'), page);
  assert.equal(argAfter(probe.args, '-referer'), 'https://news.example.com/');
  await r.engine.close();
});
test('J: a reader find\'s format on another origin still gets only the origin, and none from https to http', async () => {
  for (const [format, expected] of [['https://cdn.other.net/x.mp4', 'https://news.example.com/'], ['http://cdn.other.net/x.mp4', undefined]] as const) {
    const r = rig(pageThenStreams(() => ({ id: 'p', title: 'P', formats: [{ url: format, ext: 'mp4' }] })));
    await r.engine.inspectPage({ pageUrl: PAGE, streams: [{ url: 'https://news.example.com/v.mp4', referer: PAGE }] }, { reader: true });
    const probe = r.runs.find(run => run.tool === 'ffprobe')!;
    assert.equal(probe.args.includes('-referer') ? argAfter(probe.args, '-referer') : undefined, expected, format);
    await r.engine.close();
  }
});

// ---- the format addresses of a reader find's info.json
const REFUSAL = "ERROR: The extracted extension ('IRZXSOY') is unusual and will be skipped for safety reasons.";
function oddReader(formats: { url: string }[], seen: { loaded?: any; loads: number }): Behaviour {
  const raw = { id: 's', title: 'Odd', formats: formats.map((f, i) => ({ format_id: String(i), ext: 'IRZXSOY', protocol: 'https', vcodec: 'h264', acodec: 'aac', height: 720, ...f })) };
  return (c, args) => {
    if (args.includes('--dump-single-json')) return target(args) === PAGE ? fail('ERROR: Unsupported URL: x')(c) : json(raw)(c);
    if (!args.includes('--load-info-json')) return fail(REFUSAL)(c);
    seen.loads++;
    seen.loaded = JSON.parse(fs.readFileSync(argAfter(args, '--load-info-json'), 'utf8'));
    setTimeout(() => { const file = path.join(path.dirname(argAfter(args, '--output')), 'source.mp4'); fs.writeFileSync(file, 'x'.repeat(2000)); c.stdout.write(`FILE:${file}\n`); c.finish(0); }, 0);
  };
}
test('D: a reader job from info.json keeps only format addresses whose host resolves publicly', async () => {
  const seen = { loads: 0 } as { loaded?: any; loads: number };
  const r = rig(oddReader([{ url: 'https://inner.example.org/a.IRZXSOY' }, { url: 'https://cdn.other.net/b.IRZXSOY' }], seen), { answers: { 'inner.example.org': '192.168.1.20' } });
  const [item] = await r.engine.inspectPage({ pageUrl: PAGE, streams: [{ url: 'https://cdn.other.net/s.IRZXSOY' }] }, { reader: true });
  r.engine.enqueue([{ media: item, format: 'mp4', quality: 720 }]);
  await done(r.engine);
  assert.equal(r.engine.jobs[0].status, 'done', r.engine.jobs[0].error ?? '');
  assert.deepEqual(seen.loaded.formats.map((f: any) => f.url), ['https://cdn.other.net/b.IRZXSOY']);
  assert.ok(r.lookups.includes('inner.example.org'));
  await r.engine.close();
});
test('D: when every format address is private the reader job fails and nothing loads; a failed lookup is retryable', async () => {
  const seen = { loads: 0 } as { loaded?: any; loads: number };
  const r = rig(oddReader([{ url: 'https://inner.example.org/a.IRZXSOY' }], seen), { answers: { 'inner.example.org': '192.168.1.20' } });
  r.answers['inner.example.org'] = '93.184.216.40'; // public while checked
  const [item] = await r.engine.inspectPage({ pageUrl: PAGE, streams: [{ url: 'https://cdn.other.net/s.IRZXSOY' }] }, { reader: true });
  r.answers['inner.example.org'] = '192.168.1.20';
  r.engine.enqueue([{ media: item, format: 'mp4', quality: 720 }]);
  await done(r.engine);
  assert.equal(r.engine.jobs[0].status, 'error');
  assert.match(r.engine.jobs[0].error ?? '', /own network/);
  assert.equal(seen.loads, 0);
  await r.engine.close();

  const seen2 = { loads: 0 } as { loaded?: any; loads: number };
  const r2 = rig(oddReader([{ url: 'https://gone.example.org/a.IRZXSOY' }, { url: 'https://cdn.other.net/b.IRZXSOY' }], seen2), { engine: { retryDelayMs: 60_000 } });
  const [item2] = await r2.engine.inspectPage({ pageUrl: PAGE, streams: [{ url: 'https://cdn.other.net/s.IRZXSOY' }] }, { reader: true });
  r2.engine.enqueue([{ media: item2, format: 'mp4', quality: 720 }]);
  await wait(() => r2.lookups.includes('gone.example.org') && r2.engine.jobs[0].status !== 'downloading' && r2.engine.jobs[0].status !== 'queued');
  assert.equal(seen2.loads, 0);
  assert.notEqual(r2.engine.jobs[0].status, 'done');
  assert.match(`${r2.engine.jobs[0].status} ${r2.engine.jobs[0].error ?? ''}`, /reconnecting|connection|network|internet/i);
  await r2.engine.close();
});
