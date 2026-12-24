import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { Engine } from '../electron/engine';

// What reaches yt-dlp and ffprobe for a stream the in-app page reader found.
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mk-reader-guard-'));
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
function rig(ytdlp: Behaviour, options: any = {}, ffprobe?: Behaviour) {
  const runs: { tool: string; args: string[]; child: any }[] = [];
  const stub: any = (file: string, args: string[]) => {
    const tool = path.basename(file).replace(/\.exe$/, '');
    const c = child();
    runs.push({ tool, args, child: c });
    if (tool === 'yt-dlp') ytdlp(c, args);
    else if (tool === 'ffprobe') (ffprobe ?? ((p: any) => setTimeout(() => { p.stdout.write(JSON.stringify({ streams: [{ codec_type: 'video', codec_name: 'h264', width: 320, height: 180 }, { codec_type: 'audio', codec_name: 'aac' }], format: { duration: '10' } })); p.finish(0); }, 0)))(c, args);
    else if (tool === 'ffmpeg') setTimeout(() => { fs.writeFileSync(args[args.length - 1], 'y'.repeat(500)); c.stdout.write('progress=end\n'); c.finish(0); }, 0);
    return c;
  };
  const directory = temp();
  const lookups: string[] = [];
  const answers: Record<string, string> = { 'cdn.other.net': '93.184.216.34', 'video.example.com': '93.184.216.35', 'news.example.com': '93.184.216.36', ...(options.answers ?? {}) };
  const lookup = async (host: string) => { lookups.push(host); if (!answers[host]) throw new Error('ENOTFOUND'); return [{ address: answers[host] }]; };
  const engine = new Engine({ data: path.join(directory, 'data'), downloads: path.join(directory, 'out'), tools: directory, spawn: stub, lookup, auth: async () => ({ args: ['--cookies', 'jar.txt'], dispose: () => {} }), ...options.engine });
  return { engine, runs, lookups, answers, ytdlp: () => runs.filter(r => r.tool === 'yt-dlp') };
}
const json = (value: any) => (c: any) => setTimeout(() => { c.stdout.write(JSON.stringify(value)); c.finish(0); }, 0);
const fail = (message: string) => (c: any) => setTimeout(() => c.finish(1, message), 0);
const target = (args: string[]) => args[args.length - 1];
const argAfter = (args: string[], flag: string) => args[args.indexOf(flag) + 1];
/** The page itself is unsupported; every stream reads; a download writes source.mp4. */
const pageThenStreams = (info: (url: string) => any): Behaviour => (c, args) => {
  if (args.includes('--dump-single-json')) return target(args) === PAGE ? fail('ERROR: Unsupported URL: x')(c) : json(info(target(args)))(c);
  setTimeout(() => { const file = path.join(path.dirname(argAfter(args, '--output')), 'source.mp4'); fs.writeFileSync(file, 'x'.repeat(2000)); c.stdout.write(`FILE:${file}\n`); c.finish(0); }, 0);
};
const infoFor = (url: string) => ({ id: url.split('/').pop(), title: 'V', formats: [fmt()] });
const done = (engine: Engine) => wait(() => engine.jobs.length > 0 && ['done', 'error'].includes(engine.jobs[0].status));

test('a reader stream whose name resolves to a private address never reaches yt-dlp', async () => {
  const { engine, ytdlp, lookups } = rig(pageThenStreams(infoFor), { answers: { 'evil.example.org': '192.168.1.1' } });
  const items = await engine.inspectPage({ pageUrl: PAGE, streams: [{ url: 'https://evil.example.org/a.m3u8' }, { url: 'https://cdn.other.net/b.m3u8' }], all: true }, { reader: true });
  assert.deepEqual(items.map(item => item.url), ['https://cdn.other.net/b.m3u8']);
  assert.ok(!ytdlp().some(run => target(run.args).includes('evil.example.org')));
  assert.ok(lookups.includes('evil.example.org'));
  await assert.rejects(engine.inspectPage({ pageUrl: PAGE, streams: [{ url: 'https://evil.example.org/a.m3u8' }] }, { reader: true }), (e: any) => e.code === 'failed' && /own network/.test(e.message));
  await engine.close();
});
test('a failed lookup refuses the stream too, and the extension path (no reader flag) is unchanged', async () => {
  const { engine, ytdlp } = rig(pageThenStreams(infoFor));
  await assert.rejects(engine.inspectPage({ pageUrl: PAGE, streams: [{ url: 'https://nowhere.example.org/a.m3u8' }] }, { reader: true }));
  assert.ok(!ytdlp().some(run => target(run.args).includes('nowhere.example.org')));
  const items = await engine.inspectPage({ pageUrl: PAGE, streams: [{ url: 'https://nowhere.example.org/a.m3u8' }] });
  assert.equal(items.length, 1);
  await engine.close();
});
test('ffprobe of a reader stream is checked too: a format address on a private host is not probed', async () => {
  const { engine, runs } = rig(pageThenStreams(url => ({ id: 'p', title: 'P', formats: [{ url: 'https://inner.example.org/x.mp4', ext: 'mp4' }] })), { answers: { 'inner.example.org': '10.0.0.8' } });
  await engine.inspectPage({ pageUrl: PAGE, streams: [{ url: 'https://cdn.other.net/b.mp4' }] }, { reader: true }).catch(() => undefined);
  assert.ok(!runs.some(run => run.tool === 'ffprobe'));
  await engine.close();
});
test('a reader job checks its address again before yt-dlp runs: a name that now resolves privately fails the job', async () => {
  const r = rig(pageThenStreams(infoFor));
  const [item] = await r.engine.inspectPage({ pageUrl: PAGE, streams: [{ url: 'https://cdn.other.net/b.m3u8' }] }, { reader: true });
  r.answers['cdn.other.net'] = '127.0.0.1';
  const before = r.ytdlp().length;
  r.engine.enqueue([{ media: item, format: 'mp4', quality: 720 }]);
  await done(r.engine);
  assert.equal(r.engine.jobs[0].status, 'error');
  assert.match(r.engine.jobs[0].error ?? '', /own network/);
  assert.equal(r.ytdlp().length, before);
  assert.equal((r.engine.jobs[0] as any).readerFound, true);
  await r.engine.close();
});

test('a reader stream carries only the referer the rule allows', async () => {
  const { engine, ytdlp } = rig(pageThenStreams(infoFor));
  await engine.inspectPage({ pageUrl: PAGE, streams: [{ url: 'https://cdn.other.net/b.m3u8', referer: '' }, { url: 'https://news.example.com/v.m3u8', referer: PAGE }, { url: 'http://cdn.other.net/c.mp4' }], all: true }, { reader: true });
  const refererOf = (host: string) => { const run = ytdlp().find(r => target(r.args).startsWith(host)); return run && run.args.includes('--referer') ? argAfter(run.args, '--referer') : undefined; };
  assert.equal(refererOf('https://cdn.other.net/b'), 'https://news.example.com/');
  assert.equal(refererOf('https://news.example.com/v'), 'https://news.example.com/story?id=7');
  assert.equal(refererOf('http://cdn.other.net/c'), undefined);
  await engine.close();
});

test('a reader stream on another site runs without the saved sign-in, for the check and for its job', async () => {
  const r = rig(pageThenStreams(infoFor));
  const items = await r.engine.inspectPage({ pageUrl: PAGE, streams: [{ url: 'https://cdn.other.net/b.m3u8' }, { url: 'https://video.example.com/s.m3u8' }], all: true }, { reader: true });
  const read = (host: string) => r.ytdlp().find(run => run.args.includes('--dump-single-json') && target(run.args).startsWith(host))!.args;
  assert.ok(!read('https://cdn.other.net').includes('jar.txt'));
  assert.ok(read('https://video.example.com').includes('jar.txt'));
  assert.ok(read(PAGE).includes('jar.txt'));
  const cross = items.find(item => item.url.startsWith('https://cdn.other.net'))!;
  const same = items.find(item => item.url.startsWith('https://video.example.com'))!;
  r.engine.enqueue([{ media: cross, format: 'mp4', quality: 720 }]);
  await done(r.engine);
  assert.equal(r.engine.jobs[0].status, 'done', r.engine.jobs[0].error ?? '');
  assert.equal((r.engine.jobs[0] as any).noAuth, true);
  assert.ok(!r.ytdlp().at(-1)!.args.includes('jar.txt'));
  r.engine.enqueue([{ media: same, format: 'mp4', quality: 720 }]);
  await done(r.engine);
  assert.equal(r.engine.jobs[0].status, 'done', r.engine.jobs[0].error ?? '');
  assert.ok(r.ytdlp().at(-1)!.args.includes('jar.txt'));
  // The flag is saved, so a restart keeps it.
  const saved = JSON.parse(fs.readFileSync(path.join((r.engine as any).options.data, 'state.json'), 'utf8')).jobs;
  assert.equal(saved.find((job: any) => job.url.startsWith('https://cdn.other.net')).noAuth, true);
  await r.engine.close();
});

test('aborting a check kills its running tools and frees both check slots at once', async () => {
  // yt-dlp never answers a read until killed: the two checks hold both slots.
  const r = rig((c, args) => { if (target(args) === PAGE) fail('ERROR: Unsupported URL: x')(c); });
  const one = new AbortController(), two = new AbortController();
  const first = r.engine.inspectPage({ pageUrl: PAGE, streams: [{ url: 'https://cdn.other.net/a.m3u8' }] }, { reader: true, signal: one.signal });
  const second = r.engine.inspect('https://cdn.other.net/typed', { signal: two.signal });
  await wait(() => r.ytdlp().filter(run => target(run.args) !== PAGE).length === 2);
  // A third check waits its turn; its own abort leaves the queue without taking a slot.
  const three = new AbortController();
  const third = r.engine.inspectPage({ pageUrl: PAGE, streams: [] }, { signal: three.signal });
  three.abort();
  await assert.rejects(third);
  const started = Date.now();
  one.abort(); two.abort();
  await assert.rejects(first); await assert.rejects(second);
  assert.ok(Date.now() - started < 1000);
  assert.ok(r.ytdlp().filter(run => target(run.args) !== PAGE).every(run => run.child.killed));
  // Both slots are free: two new checks start right away.
  (r.engine as any).options.spawn = (file: string, args: string[]) => { const c = child(); r.runs.push({ tool: path.basename(file).replace(/\.exe$/, ''), args, child: c }); json({ id: 'z', title: 'Z', formats: [fmt()] })(c); return c; };
  const results = await Promise.all([r.engine.inspect('https://cdn.other.net/x1'), r.engine.inspect('https://cdn.other.net/x2')]);
  assert.equal(results.length, 2);
  await r.engine.close();
});
