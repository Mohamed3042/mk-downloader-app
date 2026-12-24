import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawn, execFileSync } from 'node:child_process';
import { Engine } from '../electron/engine';
import { PROBE_REQUEST_BUDGET, probeReferer } from '../electron/sniff-rules';

// The check of a direct file with the real bundled ffprobe: a long page referer, a redirect that sets cookies, and an MP4 whose
// index sits at the end, so ffprobe seeks and its later requests carry the cookies too. FFmpeg 4.0.2 built
// each request in 4 KB: the request after the redirect failed ("overlong headers") and the check said "not media".
const tools = path.resolve(`vendor/${process.platform === 'win32' ? 'win' : 'mac'}-${process.arch}`);
const exe = process.platform === 'win32' ? '.exe' : '';
const hasTools = fs.existsSync(path.join(tools, 'manifest.json'));
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

type Seen = { path: string; bytes: number; cookie: number; range: string; referer: string };
async function server(clip: Buffer, cookie: number) {
  const seen: Seen[] = [];
  const box = http.createServer({ maxHeaderSize: 64 * 1024 }, (req, res) => {
    const raw = `${req.method} ${req.url} HTTP/1.1\r\n${req.rawHeaders.map((v, i) => (i % 2 ? `${v}\r\n` : `${v}: `)).join('')}\r\n`;
    seen.push({ path: req.url!, bytes: Buffer.byteLength(raw), cookie: (req.headers.cookie || '').length, range: String(req.headers.range || ''), referer: String(req.headers.referer || '') });
    if (req.url!.startsWith('/start/')) {
      // A redirect to a longer address that sets two cookies, as a CDN token hop does.
      res.writeHead(302, { Location: `/v/${'r'.repeat(650)}.mp4`, 'Set-Cookie': [`a=${'x'.repeat(cookie)}; Path=/`, `b=${'y'.repeat(cookie)}; Path=/`] });
      return res.end();
    }
    const range = /bytes=(\d+)-(\d*)/.exec(String(req.headers.range || ''));
    if (!range) { res.writeHead(200, { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Content-Length': clip.length }); return res.end(clip); }
    const start = Number(range[1]); const end = range[2] ? Number(range[2]) : clip.length - 1;
    res.writeHead(206, { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${clip.length}`, 'Content-Length': end - start + 1 });
    res.end(clip.subarray(start, end + 1));
  });
  await new Promise<void>(resolve => box.listen(0, '127.0.0.1', () => resolve()));
  return { seen, base: `http://127.0.0.1:${(box.address() as any).port}`, close: () => new Promise(resolve => box.close(resolve)) };
}
/** An engine whose yt-dlp is a stand-in (the page is unsupported, the stream is a plain file with no codecs, so it is probed) and
 *  whose ffprobe is the real bundled one. */
function engineFor(page: string) {
  const stub: any = (file: string, args: string[], options: any) => {
    if (!path.basename(file).startsWith('yt-dlp')) return spawn(file, args, options);
    const c: any = new EventEmitter();
    c.stdout = new PassThrough(); c.stderr = new PassThrough(); c.kill = () => {};
    const url = args[args.length - 1];
    setTimeout(() => {
      if (url === page) c.stderr.write('ERROR: Unsupported URL: x');
      else c.stdout.write(JSON.stringify({ id: 'v', title: 'V', formats: [{ url, ext: 'mp4', protocol: 'http' }] }));
      c.stdout.end(); c.stderr.end(); setTimeout(() => c.emit('close', url === page ? 1 : 0), 2);
    }, 0);
    return c;
  };
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mk-probe-request-'));
  return new Engine({ data: path.join(directory, 'data'), downloads: path.join(directory, 'out'), tools, spawn: stub, allowPrivateTargets: true });
}
let clip: Buffer | undefined;
/** Five seconds of H.264 + AAC, index at the end (no faststart). */
function mp4() {
  if (clip) return clip;
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mk-probe-clip-')), 'clip.mp4');
  execFileSync(path.join(tools, `ffmpeg${exe}`), ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24', '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', file]);
  return (clip = fs.readFileSync(file));
}
/** A page address on the test server (the engine drops a stream on this PC behind a public page) that makes referer + format
 *  address + user agent exactly `total` characters. */
const pageOf = (total: number) => (start: string) => { const base = `${start.slice(0, start.indexOf('/start/'))}/story?q=`; return base + 'b'.repeat(total - start.length - UA.length - base.length); };
async function check(referer: (start: string) => string, cookie: number) {
  const box = await server(mp4(), cookie);
  const start = `${box.base}/start/${'s'.repeat(600)}`;
  const page = referer(start);
  const engine = engineFor(page);
  try {
    const items = await engine.inspectPage({ pageUrl: page, streams: [{ url: start, referer: page }], userAgent: UA });
    return { items, seen: box.seen, start, page };
  } finally { await engine.close(); await box.close(); }
}

test('a direct file behind a ~2,000-character referer, a redirect and cookies is read as media (failed under ffprobe 4.0.2)', { skip: !hasTools }, async () => {
  const { items, seen, start, page } = await check(pageOf(2000), 1100);
  assert.equal(page.length + start.length + UA.length, 2000);
  assert.equal(items.length, 1);
  assert.ok(items[0].hasVideo && items[0].hasAudio, JSON.stringify(items[0]));
  // The full referer went (it fits the budget), the redirect was followed, and later requests passed 4 KB with the cookies on.
  assert.equal(seen[0].referer, page);
  const later = seen.filter(s => s.cookie > 0);
  assert.ok(later.length >= 2, JSON.stringify(seen.map(s => s.bytes)));
  assert.ok(later.some(s => s.bytes > 4096 && s.range && !/^bytes=0-/.test(s.range)), 'a seek after the redirect, over 4 KB, cookies on');
});

test('at the probe budget, cookies of about 3 KB on later requests still fit what the bundled ffprobe can send', { skip: !hasTools }, async () => {
  // A referer that makes referer + address + user agent exactly PROBE_REQUEST_BUDGET: probeReferer keeps it whole.
  const { items, seen, start, page } = await check(pageOf(PROBE_REQUEST_BUDGET), 1500);
  assert.equal(page.length + start.length + UA.length, PROBE_REQUEST_BUDGET);
  assert.equal(probeReferer(page, start, start, true, UA), page);
  assert.ok(items[0]?.hasVideo && items[0]?.hasAudio, JSON.stringify(items));
  assert.equal(seen[0].referer, page);
  assert.ok(Math.max(...seen.map(s => s.bytes)) > 7000, JSON.stringify(seen.map(s => s.bytes)));
});
