import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawn, execFileSync } from 'node:child_process';
import { Engine } from '../electron/engine';

const tools = path.resolve(`vendor/${process.platform === 'win32' ? 'win' : 'mac'}-${process.arch}`);
const exe = process.platform === 'win32' ? '.exe' : '';
const hasTools = fs.existsSync(path.join(tools, 'manifest.json'));
const temp = (name: string) => fs.mkdtempSync(path.join(os.tmpdir(), `mk-${name}-`));
const wait = async (ok: () => boolean, limit = 20000) => { const start = Date.now(); while (!ok()) { if (Date.now() - start > limit) throw new Error('Timed out'); await new Promise(resolve => setTimeout(resolve, 20)); } };

/** A yt-dlp stand-in that stays open until killed or finished. The real ffmpeg and ffprobe still run. */
function fake() {
  const runs: { args: string[]; child: any }[] = [];
  const stub: any = (file: string, args: string[], options: any) => {
    if (!path.basename(file).startsWith('yt-dlp')) return spawn(file, args, options);
    const child: any = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.finish = (code: number, message = '') => { if (child.done) return; child.done = true; if (message) child.stderr.write(message); child.stdout.end(); child.stderr.end(); setTimeout(() => child.emit('close', code), 5); };
    child.kill = () => child.finish(1);
    child.line = (text: string) => child.stdout.write(`${text}\n`);
    runs.push({ args, child });
    return child;
  };
  return { stub, runs };
}
/** A one-shot yt-dlp for inspect: answers each call from the list of [exit code, text]. */
function scripted(steps: readonly (readonly [number, string])[]) {
  const seen: string[][] = [];
  const stub: any = (_file: string, args: string[]) => {
    const child: any = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.kill = () => {};
    const [code, text] = steps[Math.min(seen.length, steps.length - 1)]; seen.push(args);
    setTimeout(() => { (code ? child.stderr : child.stdout).write(text); child.stdout.end(); child.stderr.end(); setTimeout(() => child.emit('close', code), 5); }, 0);
    return child;
  };
  return { stub, seen };
}
const engineWith = (stub: any, name = 'direct') => { const directory = temp(name); return { directory, engine: new Engine({ data: path.join(directory, 'data'), downloads: path.join(directory, 'out'), tools, spawn: stub }) }; };
const request = (extra: any = {}) => ({ url: 'https://site.test/watch/1', title: 'Page title', format: 'mp4' as const, quality: 720, ...extra });
const argAfter = (args: string[], name: string) => args[args.indexOf(name) + 1];
const workOf = (engine: Engine, id: string) => path.join(engine.directory, `.mk-download-${id}`);
const metaLine = (value: any) => `META:${JSON.stringify(value)}`;
const partialTs = (file: string) => execFileSync(path.join(tools, `ffmpeg${exe}`), ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24', '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-f', 'mpegts', file]);

test('enqueueDirect creates a job at once with a title and audio, no inspect needed', async () => {
  const { engine } = engineWith(fake().stub);
  const id = engine.enqueueDirect(request({ title: '   ', thumbnail: 'javascript:alert(1)' }));
  const job = engine.jobs[0];
  assert.equal(job.jobId, id); assert.equal(job.hasAudio, true); assert.equal(job.title, 'site.test'); assert.equal(job.thumbnail, undefined); assert.equal(job.fromBrowser, true); assert.equal(job.playlistIndex, 1);
  await engine.close();
});
test('enqueueDirect builds yt-dlp arguments with context, sort cap and the URL after --', async () => {
  const { stub, runs } = fake();
  const { engine } = engineWith(stub);
  engine.enqueueDirect(request({ referer: 'https://site.test/', userAgent: 'UA/1', playlistIndex: 3 }));
  await wait(() => runs.length === 1);
  const { args } = runs[0];
  assert.equal(argAfter(args, '--referer'), 'https://site.test/'); assert.equal(argAfter(args, '--user-agent'), 'UA/1');
  assert.equal(argAfter(args, '--playlist-items'), '3');
  assert.equal(argAfter(args, '-S'), 'res:720,fps,vcodec:h264,acodec:aac'); assert.equal(argAfter(args, '-f'), 'bv*+ba/b');
  assert.ok(args.includes('before_dl:META:%(.{title,thumbnail,duration,is_live,extractor_key,manifest_url})j'));
  assert.deepEqual(args.slice(-2), ['--', 'https://site.test/watch/1']);
  assert.ok(!args.includes('--cookies'));
  await engine.close();
});
test('mp3 uses the audio selection and best quality keeps resolution first', async () => {
  const { stub, runs } = fake();
  const { engine } = engineWith(stub);
  engine.enqueueDirect(request({ format: 'mp3', quality: 192 }));
  engine.enqueueDirect(request({ url: 'https://site.test/watch/2', quality: 0 }));
  await wait(() => runs.length === 2);
  const mp3 = runs.find(run => run.args.includes('https://site.test/watch/1'))!.args;
  const best = runs.find(run => run.args.includes('https://site.test/watch/2'))!.args;
  assert.equal(argAfter(mp3, '-f'), 'bestaudio/best'); assert.ok(!mp3.includes('-S'));
  assert.equal(argAfter(best, '-S'), 'res,fps,vcodec:h264,acodec:aac');
  await engine.close();
});
test('enqueueDirect refuses CR or LF in headers, bad formats and bad links', async () => {
  const { engine } = engineWith(fake().stub);
  assert.throws(() => engine.enqueueDirect(request({ referer: 'https://a.test/\r\nX: 1' })), /refused/);
  assert.throws(() => engine.enqueueDirect(request({ userAgent: 'a\nb' })), /refused/);
  assert.throws(() => engine.enqueueDirect(request({ format: 'exe' })));
  assert.throws(() => engine.enqueueDirect(request({ format: 'mp3', quality: 7 })));
  assert.throws(() => engine.enqueueDirect(request({ quality: -1 })));
  assert.throws(() => engine.enqueueDirect(request({ url: 'file:///c:/secret' })));
  assert.equal(engine.jobs.length, 0);
  await engine.close();
});
test('the same url, format, quality and item while active returns the existing job', async () => {
  const { engine } = engineWith(fake().stub);
  const first = engine.enqueueDirect(request());
  assert.equal(engine.enqueueDirect(request()), first);
  assert.notEqual(engine.enqueueDirect(request({ quality: 360 })), first);
  assert.notEqual(engine.enqueueDirect(request({ playlistIndex: 2 })), first);
  assert.equal(engine.jobs.length, 3);
  await engine.close();
});
test('META corrects title and thumbnail; Generic junk titles leave the page title alone', async () => {
  const { stub, runs } = fake();
  const { engine } = engineWith(stub);
  engine.enqueueDirect(request());
  await wait(() => runs.length === 1);
  const job = engine.jobs[0];
  runs[0].child.line(metaLine({ title: 'master', extractor_key: 'Generic', thumbnail: 'https://i.test/a.jpg', duration: 12 }));
  await wait(() => job.duration === 12);
  assert.equal(job.title, 'Page title'); assert.equal(job.thumbnail, 'https://i.test/a.jpg');
  runs[0].child.line('META:{broken');
  runs[0].child.line(metaLine({ title: 'Real name', extractor_key: 'Youtube' }));
  await wait(() => job.title === 'Real name'); assert.equal(job.site, 'Youtube');
  await engine.close();
});
test('live jobs do not use a worker, and a META flip frees a slot', async () => {
  const { stub, runs } = fake();
  const { engine } = engineWith(stub);
  engine.enqueueDirect(request({ url: 'https://site.test/1' }));
  engine.enqueueDirect(request({ url: 'https://site.test/2' }));
  engine.enqueueDirect(request({ url: 'https://site.test/3' }));
  await wait(() => runs.length === 2);
  assert.equal(engine.jobs.filter(job => job.status === 'queued').length, 1);
  engine.enqueueDirect(request({ url: 'https://site.test/live', live: true }));
  await wait(() => runs.length === 3);
  assert.ok(runs[2].args.includes('https://site.test/live'));
  assert.equal(engine.jobs.filter(job => job.status === 'queued').length, 1);
  runs[0].child.line(metaLine({ is_live: true }));
  await wait(() => runs.length === 4);
  assert.equal(engine.jobs.filter(job => job.status === 'queued').length, 0);
  await engine.close();
});
test('context stays in memory: not in state.json, not on the job, lease deleted after the run', async () => {
  const { stub, runs } = fake();
  const { engine, directory } = engineWith(stub);
  const cookies = '# Netscape HTTP Cookie File\n.site.test\tTRUE\t/\tTRUE\t0\tsid\tSECRETCOOKIE\n';
  engine.enqueueDirect(request({ referer: 'https://SECRETREFERER.test/', userAgent: 'SECRETAGENT', cookies }));
  await wait(() => runs.length === 1);
  const lease = argAfter(runs[0].args, '--cookies');
  assert.match(path.basename(lease), /^lease-[a-f0-9-]{36}\.txt$/);
  assert.ok(fs.readFileSync(lease, 'utf8').includes('SECRETCOOKIE'));
  assert.equal(runs[0].args.filter(arg => arg === '--cookies').length, 1);
  await wait(() => engine.jobs[0].status === 'downloading' && fs.existsSync(path.join(directory, 'data', 'state.json')));
  const state = fs.readFileSync(path.join(directory, 'data', 'state.json'), 'utf8');
  for (const secret of ['SECRET', 'lease-']) { assert.ok(!state.includes(secret), secret); assert.ok(!JSON.stringify(engine.snapshot()).includes(secret), secret); }
  runs[0].child.finish(1, 'ERROR: HTTP Error 403: Forbidden');
  await wait(() => engine.jobs[0].status === 'error');
  assert.ok(!fs.existsSync(lease));
  await engine.close();
});
test('the Accounts session never joins a run that has its own cookies', async () => {
  const { stub, runs } = fake();
  const directory = temp('accounts-skip'); let acquired = 0;
  const engine = new Engine({ data: path.join(directory, 'data'), downloads: path.join(directory, 'out'), tools, spawn: stub, auth: async () => { acquired++; return { args: ['--cookies-from-browser', 'firefox'], dispose: () => {} }; } });
  engine.enqueueDirect(request({ cookies: '# Netscape HTTP Cookie File\n.site.test\tTRUE\t/\tTRUE\t0\tsid\tv\n' }));
  await wait(() => runs.length === 1);
  assert.equal(acquired, 0); assert.ok(!runs[0].args.includes('--cookies-from-browser'));
  await engine.close();
});
test('header-only cookies mean no cookies, not an error', async () => {
  const { stub, runs } = fake();
  const { engine } = engineWith(stub);
  engine.enqueueDirect(request({ cookies: '# Netscape HTTP Cookie File\n' }));
  await wait(() => runs.length === 1);
  assert.ok(!runs[0].args.includes('--cookies'));
  await engine.close();
});
test('after a restart retry asks for context again, then uses what it is given', async () => {
  const { stub, runs } = fake();
  const { engine, directory } = engineWith(stub);
  const id = engine.enqueueDirect(request({ referer: 'https://site.test/', cookies: '# Netscape HTTP Cookie File\n.site.test\tTRUE\t/\tTRUE\t0\tsid\tv\n' }));
  await wait(() => runs.length === 1);
  runs[0].child.finish(1, 'ERROR: HTTP Error 403: Forbidden');
  await wait(() => engine.jobs[0].status === 'error');
  await engine.close();
  const next = fake();
  const restarted = new Engine({ data: path.join(directory, 'data'), downloads: path.join(directory, 'out'), tools, spawn: next.stub });
  assert.throws(() => restarted.retry(id), (error: any) => error.code === 'needs-session');
  restarted.retry(id, { referer: 'https://site.test/again', userAgent: 'UA/2', cookies: '# Netscape HTTP Cookie File\n.site.test\tTRUE\t/\tTRUE\t0\tsid\tv\n' });
  await wait(() => next.runs.length === 1);
  assert.equal(argAfter(next.runs[0].args, '--referer'), 'https://site.test/again');
  await restarted.close();
});
test('a failed job keeps its error code for the bubble and ends with one finished event', async () => {
  const { stub, runs } = fake();
  const { engine } = engineWith(stub);
  const finished: string[] = [];
  engine.on('finished', job => finished.push(job.status));
  engine.enqueueDirect(request());
  await wait(() => runs.length === 1);
  runs[0].child.finish(1, 'ERROR: Sign in to confirm your age');
  await wait(() => engine.jobs[0].status === 'error');
  assert.equal(engine.jobs[0].code, 'needs-session'); assert.deepEqual(finished, ['error']);
  await engine.close();
});
test('live: pause is refused and a temporary failure never restarts the recording', async () => {
  const { stub, runs } = fake();
  const { engine } = engineWith(stub);
  const id = engine.enqueueDirect(request({ live: true }));
  await wait(() => runs.length === 1);
  assert.throws(() => engine.pause(id), /recording/i);
  runs[0].child.finish(1, 'ERROR: Connection timed out');
  await wait(() => engine.jobs[0].status === 'error');
  assert.equal(engine.jobs[0].retryAt, undefined); assert.equal(runs.length, 1);
  await engine.close();
});
test('stop outside a recording is refused', async () => {
  const { engine } = engineWith(fake().stub);
  const id = engine.enqueueDirect(request());
  assert.throws(() => engine.stop(id), /recording/i);
  assert.throws(() => engine.stop('nope'), /recording/i);
  await engine.close();
});
test('stop turns a partial MPEG-TS with a .part name into a playable MP4', { skip: !hasTools }, async () => {
  const { stub, runs } = fake();
  const { engine } = engineWith(stub, 'stop');
  const id = engine.enqueueDirect(request({ live: true, quality: 0, title: 'My stream' }));
  await wait(() => runs.length === 1);
  partialTs(path.join(workOf(engine, id), 'source.mp4.part'));
  engine.stop(id);
  const job = engine.jobs[0];
  await wait(() => job.status === 'done' || job.status === 'error', 60000);
  assert.equal(job.status, 'done', job.error ?? ''); assert.equal(job.live, true); assert.equal(runs.length, 1);
  assert.equal(path.basename(job.file!), 'My stream.mp4');
  const probe = JSON.parse(execFileSync(path.join(tools, `ffprobe${exe}`), ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', job.file!], { encoding: 'utf8' }));
  assert.ok(Math.abs(Number(probe.format.duration) - 3) < 0.6); assert.ok(probe.streams.some((s: any) => s.codec_name === 'h264'));
  assert.ok(!fs.existsSync(workOf(engine, id)));
  await engine.close();
});
test('a dropped connection and quitting take the same path as Stop', { skip: !hasTools }, async () => {
  for (const ending of ['dropped', 'quit']) {
    const { stub, runs } = fake();
    const { engine } = engineWith(stub, ending);
    const id = engine.enqueueDirect(request({ live: true, quality: 0 }));
    await wait(() => runs.length === 1);
    partialTs(path.join(workOf(engine, id), 'source.mp4.part'));
    const job = engine.jobs[0];
    if (ending === 'dropped') runs[0].child.finish(1, 'ERROR: Connection reset');
    else await engine.close();
    await wait(() => job.status === 'done' || job.status === 'error', 60000);
    assert.equal(job.status, 'done', `${ending}: ${job.error}`);
    assert.ok(fs.existsSync(job.file!));
    await engine.close();
  }
});
test('after a restart, retry converts the saved capture without running yt-dlp', { skip: !hasTools }, async () => {
  const directory = temp('reconvert');
  const jobId = '11111111-2222-3333-4444-555555555555';
  const out = path.join(directory, 'out'); const work = path.join(out, `.mk-download-${jobId}`);
  fs.mkdirSync(work, { recursive: true });
  const job = { jobId, id: 'x', url: 'https://site.test/live', title: 'Saved', site: 's', heights: [], hasAudio: true, hasVideo: true, format: 'mp4', quality: 0, status: 'downloading', progress: 0, directory: out, createdAt: '', live: true, resumable: true, hasContext: true };
  fs.writeFileSync(path.join(work, 'owner.json'), JSON.stringify({ jobId, url: job.url, format: 'mp4', quality: 0 }));
  partialTs(path.join(work, 'source.mp4.part'));
  const data = path.join(directory, 'data'); fs.mkdirSync(data);
  fs.writeFileSync(path.join(data, 'state.json'), JSON.stringify({ jobs: [job], directory: out }));
  const { stub, runs } = fake();
  const engine = new Engine({ data, downloads: out, tools, spawn: stub });
  assert.equal(engine.jobs[0].status, 'interrupted');
  engine.retry(jobId);
  await wait(() => engine.jobs[0].status === 'done' || engine.jobs[0].status === 'error', 60000);
  assert.equal(engine.jobs[0].status, 'done', engine.jobs[0].error ?? ''); assert.equal(runs.length, 0);
  await engine.close();
});
test('an unreadable partial reports a plain failure, never an empty file', { skip: !hasTools }, async () => {
  const { stub, runs } = fake();
  const { engine } = engineWith(stub, 'moov');
  const id = engine.enqueueDirect(request({ live: true, quality: 0 }));
  await wait(() => runs.length === 1);
  fs.writeFileSync(path.join(workOf(engine, id), 'source.mp4.part'), Buffer.alloc(4096, 0));
  engine.stop(id);
  const job = engine.jobs[0];
  await wait(() => job.status === 'error', 60000);
  assert.match(job.error!, /could not be read/i); assert.equal(job.file, undefined);
  assert.deepEqual(fs.readdirSync(engine.directory).filter(name => !name.startsWith('.mk-download-')), []);
  await engine.close();
});
test('a recording with nothing captured says so', async () => {
  const { stub, runs } = fake();
  const { engine } = engineWith(stub);
  const id = engine.enqueueDirect(request({ live: true }));
  await wait(() => runs.length === 1);
  engine.stop(id);
  await wait(() => engine.jobs[0].status === 'error');
  assert.match(engine.jobs[0].error!, /Nothing was recorded/);
  await engine.close();
});
test('elapsed and bytes come from the file in the work folder; progress stays 0', async () => {
  const { stub, runs } = fake();
  const { engine } = engineWith(stub);
  const id = engine.enqueueDirect(request({ live: true }));
  await wait(() => runs.length === 1);
  const job = engine.jobs[0];
  fs.writeFileSync(path.join(workOf(engine, id), 'source.mp4.part'), Buffer.alloc(5000));
  await wait(() => job.bytes === 5000, 5000);
  runs[0].child.line('MK:{"total_bytes":100,"downloaded_bytes":50}');
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(job.progress, 0);
  engine.cancel(id);
  await engine.close();
});
test('inspectPage: a sign-in wall asks for cookies first, then falls back to the streams', async () => {
  const raw = JSON.stringify({ id: '1', title: 'T', formats: [{ height: 720, vcodec: 'h264', acodec: 'aac', filesize: 5 }] });
  const wall = 'ERROR: [vimeo] 1: The web client only works when logged-in. Use --cookies';
  const request = { pageUrl: 'https://vimeo.test/1', streams: [{ url: 'https://cdn.test/a.m3u8', kind: 'hls' }] };
  const first = engineWith(scripted([[1, wall]]).stub).engine;
  await assert.rejects(first.inspectPage(request), (error: any) => error.code === 'needs-session');
  const { stub, seen } = scripted([[1, wall], [0, raw]]);
  const items = await engineWith(stub).engine.inspectPage({ ...request, cookies: '# Netscape HTTP Cookie File\n' });
  assert.equal(items[0].url, 'https://cdn.test/a.m3u8');
  assert.deepEqual(seen[1].slice(-2), ['--', 'https://cdn.test/a.m3u8']);
});
test('inspectPage: a broken extractor falls back to the streams, and reports its own failure if they fail too', async () => {
  const raw = JSON.stringify({ id: '1', title: 'T', formats: [{ height: 720, vcodec: 'h264', acodec: 'aac', filesize: 5 }] });
  const broken = 'ERROR: [site] 1: Unable to extract video data';
  const request = { pageUrl: 'https://site.test/1', streams: [{ url: 'https://cdn.test/a.m3u8', kind: 'hls' }] };
  const items = await engineWith(scripted([[1, broken], [0, raw]]).stub).engine.inspectPage(request);
  assert.equal(items[0].url, 'https://cdn.test/a.m3u8');
  await assert.rejects(engineWith(scripted([[1, broken]]).stub).engine.inspectPage({ ...request, streams: [] }), /download engine needs an update/);
});
test('inspectPage: extractor first, then streams in order, with the right arguments', async () => {
  const raw = JSON.stringify({ id: '1', title: 'T', formats: [{ height: 720, vcodec: 'h264', acodec: 'aac', filesize: 5 }] });
  const { stub, seen } = scripted([[1, 'ERROR: Unsupported URL: https://login.test/page'], [1, 'ERROR: HTTP Error 404'], [0, raw]]);
  const { engine } = engineWith(stub);
  const items = await engine.inspectPage({ pageUrl: 'https://login.test/page', streams: [{ url: 'https://cdn.test/a.m3u8', kind: 'hls', referer: 'https://login.test/' }, { url: 'https://cdn.test/b.mp4', kind: 'file' }], userAgent: 'UA/1' });
  assert.equal(items[0].url, 'https://cdn.test/b.mp4');
  assert.deepEqual(seen[0].slice(-2), ['--', 'https://login.test/page']); assert.equal(argAfter(seen[0], '--ies'), 'default,-generic');
  assert.deepEqual(seen[1].slice(-2), ['--', 'https://cdn.test/a.m3u8']); assert.ok(!seen[1].includes('--ies')); assert.equal(argAfter(seen[1], '--referer'), 'https://login.test/'); assert.equal(argAfter(seen[1], '--user-agent'), 'UA/1');
  assert.equal(argAfter(seen[2], '--referer'), 'https://login.test/');
  await engine.close();
});
test('inspectPage: no streams falls back to the generic extractor; failures keep raw codes', async () => {
  const unsupported = scripted([[1, 'ERROR: No suitable extractor'], [1, 'ERROR: Unsupported URL: x']]);
  const first = engineWith(unsupported.stub).engine;
  await assert.rejects(first.inspectPage({ pageUrl: 'https://a.test/p', streams: [] }), (error: any) => error.code === 'unsupported');
  assert.equal(unsupported.seen.length, 2); assert.ok(!unsupported.seen[1].includes('--ies'));
  await first.close();
  const login = scripted([[1, 'ERROR: Sign in to confirm your age. Use --cookies']]);
  const second = engineWith(login.stub).engine;
  await assert.rejects(second.inspectPage({ pageUrl: 'https://a.test/p' }), (error: any) => error.code === 'needs-session');
  assert.equal(login.seen.length, 1);
  await second.close();
});
test('a recording with no capture is never restarted, and claims no saved data', async () => {
  const { stub, runs } = fake();
  const { engine } = engineWith(stub);
  const id = engine.enqueueDirect(request({ live: true }));
  await wait(() => runs.length === 1);
  runs[0].child.finish(1, 'ERROR: HTTP Error 403: Forbidden');
  await wait(() => engine.jobs[0].status === 'error');
  assert.equal(engine.jobs[0].resumable, false); assert.ok(!fs.existsSync(workOf(engine, id)));
  assert.throws(() => engine.retry(id), /restarted/);
  assert.equal(engine.jobs[0].status, 'error'); assert.equal(runs.length, 1);
  await engine.close();
});
test('inspectPage: a kind page embed goes through normal extraction and survives the stream cap', async () => {
  const raw = JSON.stringify({ id: '1', title: 'T', formats: [{ height: 720, vcodec: 'h264', acodec: 'aac' }] });
  const steps: [number, string][] = [[1, 'ERROR: Unsupported URL: x'], ...Array.from({ length: 5 }, (): [number, string] => [1, 'ERROR: HTTP Error 404']), [0, raw]];
  const { stub, seen } = scripted(steps);
  const { engine } = engineWith(stub);
  const streams = [...Array.from({ length: 6 }, (_, index) => ({ url: `https://cdn.test/${index}.m3u8`, kind: 'hls' })), { url: 'https://player.test/embed/9', kind: 'page', referer: 'https://site.test/' }];
  const items = await engine.inspectPage({ pageUrl: 'https://site.test/post', streams });
  assert.equal(seen.length, 7);
  assert.deepEqual(seen[6].slice(-2), ['--', 'https://player.test/embed/9']); assert.equal(argAfter(seen[6], '--ies'), 'default,-generic'); assert.equal(argAfter(seen[6], '--referer'), 'https://site.test/');
  assert.equal(items[0].url, 'https://player.test/embed/9');
  await engine.close();
});
test('inspects wait in a queue instead of failing when two are running', async () => {
  let running = 0, peak = 0;
  const raw = JSON.stringify({ id: '1', title: 'T', formats: [{ height: 720, vcodec: 'h264', acodec: 'aac' }] });
  const stub: any = () => {
    const child: any = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.kill = () => {};
    running++; peak = Math.max(peak, running);
    setTimeout(() => { running--; child.stdout.write(raw); child.stdout.end(); child.stderr.end(); setTimeout(() => child.emit('close', 0), 2); }, 20);
    return child;
  };
  const { engine } = engineWith(stub);
  const results = await Promise.all(Array.from({ length: 5 }, (_, index) => engine.inspectPage({ pageUrl: `https://a.test/${index}` })));
  assert.equal(results.length, 5); assert.ok(peak <= 2, `peak ${peak}`);
  await engine.close();
});

test('a job without cookies resumes after a restart with no context, and never stores cookies', async () => {
  const { stub, runs } = fake();
  const { engine, directory } = engineWith(stub);
  const id = engine.enqueueDirect(request({ userAgent: 'UA/1' }));
  await wait(() => runs.length === 1);
  runs[0].child.finish(1, 'ERROR: HTTP Error 403: Forbidden');
  await wait(() => engine.jobs[0].status === 'error');
  await engine.close();
  assert.equal(engine.jobs[0].hadCookies, false);
  const next = fake();
  const restarted = new Engine({ data: path.join(directory, 'data'), downloads: path.join(directory, 'out'), tools, spawn: next.stub });
  restarted.retry(id);
  await wait(() => next.runs.length === 1);
  await restarted.close();
});
test('a cookie job stores only the fact, never the cookies', async () => {
  const { stub, runs } = fake();
  const { engine, directory } = engineWith(stub);
  engine.enqueueDirect(request({ cookies: '# Netscape HTTP Cookie File\n.site.test\tTRUE\t/\tTRUE\t0\tsid\tSECRETCOOKIE\n' }));
  await wait(() => runs.length === 1);
  assert.equal(engine.jobs[0].hadCookies, true);
  await engine.close();
  assert.ok(!fs.readFileSync(path.join(directory, 'data', 'state.json'), 'utf8').includes('SECRETCOOKIE'));
});
test('a public page cannot aim a download at a local or LAN address', async () => {
  const { stub, runs } = fake();
  const { engine } = engineWith(stub);
  for (const url of ['http://192.168.1.1/video.mp4', 'http://localhost:8080/a', 'http://router/a'])
    assert.throws(() => engine.enqueueDirect(request({ url, pageUrl: 'https://site.test/p' })), (error: any) => error.code === 'failed' && /own network/.test(error.message));
  assert.throws(() => engine.enqueueDirect(request({ url: 'http://192.168.1.1/a' })), (error: any) => error.code === 'failed');
  engine.enqueueDirect(request({ url: 'http://192.168.1.1/a', pageUrl: 'http://192.168.1.5/page' }));
  await wait(() => runs.length === 1);
  await engine.close();
});
test('private streams are dropped from a public page, and kept for a private one', async () => {
  const wall = 'ERROR: Unsupported URL';
  const streams = [{ url: 'http://192.168.1.1/a.m3u8', kind: 'hls' }];
  const publicRun = scripted([[1, wall]]);
  await assert.rejects(engineWith(publicRun.stub).engine.inspectPage({ pageUrl: 'https://site.test/p', streams }));
  assert.ok(!publicRun.seen.some(args => args.includes('http://192.168.1.1/a.m3u8')));
  const raw = JSON.stringify({ id: '1', title: 'T', formats: [{ height: 720, vcodec: 'h264', acodec: 'aac' }] });
  const privateRun = scripted([[1, wall], [0, raw]]);
  // A private page is refused unless the engine was built for local fixtures.
  const refused = scripted([[0, raw]]);
  await assert.rejects(engineWith(refused.stub).engine.inspectPage({ pageUrl: 'http://192.168.1.5/p', streams }), (error: any) => error.code === 'failed' && /own network/.test(error.message));
  await assert.rejects(engineWith(refused.stub).engine.inspectPage({ pageUrl: 'http://100.64.1.2/' }), /own network/);
  await assert.rejects(engineWith(refused.stub).engine.inspect('http://192.168.1.1/'), /own network/);
  assert.equal(refused.seen.length, 0);
  const directory = temp('private');
  const local = new Engine({ data: path.join(directory, 'data'), downloads: path.join(directory, 'out'), tools, spawn: privateRun.stub, allowPrivateTargets: true });
  await local.inspectPage({ pageUrl: 'http://192.168.1.5/p', streams });
  assert.ok(privateRun.seen.some(args => args.includes('http://192.168.1.1/a.m3u8')));
});
test('vimeo pages go to the player URL with a vimeo referer', async () => {
  const raw = JSON.stringify({ id: '1', title: 'T', webpage_url: 'https://vimeo.com/1', formats: [{ height: 720, vcodec: 'h264', acodec: 'aac' }] });
  const { stub, seen } = scripted([[0, raw]]);
  const items = await engineWith(stub).engine.inspectPage({ pageUrl: 'https://vimeo.com/123456789/abcdef12' });
  assert.equal(items[0].url, 'https://player.vimeo.com/video/123456789?h=abcdef12');
  assert.equal(seen[0].slice(-1)[0], 'https://player.vimeo.com/video/123456789?h=abcdef12');
  assert.equal(argAfter(seen[0], '--referer'), 'https://vimeo.com/');
  const direct = fake(); const { engine } = engineWith(direct.stub);
  engine.enqueueDirect(request({ url: 'https://vimeo.com/123456789' }));
  await wait(() => direct.runs.length === 1);
  assert.equal(engine.jobs[0].url, 'https://player.vimeo.com/video/123456789');
  assert.equal(argAfter(direct.runs[0].args, '--referer'), 'https://vimeo.com/');
  await engine.close();
});
test('a recording whose folder vanishes does not crash the process', async () => {
  const { stub, runs } = fake();
  const { engine } = engineWith(stub);
  const id = engine.enqueueDirect(request({ live: true, quality: 0 }));
  await wait(() => runs.length === 1);
  fs.rmSync(workOf(engine, id), { recursive: true, force: true });
  await new Promise(resolve => setTimeout(resolve, 2600));
  await engine.close();
});
test('close waits for a running inspect, so its cookie lease is gone before exit', async () => {
  const { stub, runs } = fake();
  const { engine, directory } = engineWith(stub);
  const cookieText = '# Netscape HTTP Cookie File\n.site.test\tTRUE\t/\tTRUE\t0\tsid\tv\n';
  const pending = engine.inspectPage({ pageUrl: 'https://site.test/p', cookies: cookieText }).catch(() => undefined);
  await wait(() => runs.length === 1);
  const accounts = path.join(directory, 'data', 'accounts');
  assert.ok(fs.readdirSync(accounts).length > 0);
  await engine.close();
  assert.deepEqual(fs.readdirSync(accounts), []);
  await pending;
});
test('a live capture with audio and no video saves as MP3', { skip: !hasTools }, async () => {
  const { stub, runs } = fake();
  const { engine } = engineWith(stub, 'audiolive');
  const id = engine.enqueueDirect(request({ live: true, quality: 0 }));
  await wait(() => runs.length === 1);
  execFileSync(path.join(tools, `ffmpeg${exe}`), ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '3', '-c:a', 'aac', '-f', 'adts', path.join(workOf(engine, id), 'source.aac.part')]);
  engine.stop(id);
  const job = engine.jobs[0];
  await wait(() => job.status === 'done' || job.status === 'error', 60000);
  assert.equal(job.status, 'done', job.error ?? '');
  assert.equal(job.format, 'mp3'); assert.equal(job.quality, 192); assert.ok(job.file!.endsWith('.mp3') && fs.existsSync(job.file!));
  await engine.close();
});
