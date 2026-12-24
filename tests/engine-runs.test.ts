import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { Engine, placeFile } from '../electron/engine';

const temp = (name: string) => fs.mkdtempSync(path.join(os.tmpdir(), `mk-${name}-`));
const wait = async (ok: () => boolean, limit = 10000) => { const start = Date.now(); while (!ok()) { if (Date.now() - start > limit) throw new Error('Timed out'); await new Promise(resolve => setTimeout(resolve, 10)); } };
const request = (extra: any = {}) => ({ url: 'https://site.test/watch/1', title: 'Page title', format: 'mp4' as const, quality: 720, ...extra });
const probeJson = JSON.stringify({ streams: [{ codec_type: 'video', codec_name: 'h264', pix_fmt: 'yuv420p', width: 320, height: 180 }, { codec_type: 'audio', codec_name: 'aac' }], format: { duration: '10' } });

function child(ignoreKill = false) {
  const c: any = new EventEmitter();
  c.stdout = new PassThrough(); c.stderr = new PassThrough();
  c.finish = (code: number, message = '') => { if (c.done) return; c.done = true; if (message) c.stderr.write(message); c.stdout.end(); c.stderr.end(); setTimeout(() => c.emit('close', code), 5); };
  c.kill = () => { if (!ignoreKill) c.finish(1); };
  c.line = (text: string) => c.stdout.write(`${text}\n`);
  return c;
}
/** yt-dlp, ffprobe and ffmpeg stand-ins. `ytdlp` and `ffmpeg` decide what the two long-running tools do. */
function rig(behaviour: { ytdlp?: (c: any, args: string[], index: number) => void; ffmpeg?: (c: any, args: string[]) => void; ignoreKill?: boolean } = {}, options: any = {}) {
  const runs: { tool: string; args: string[]; child: any }[] = [];
  let ytdlpCount = 0;
  const stub: any = (file: string, args: string[]) => {
    const tool = path.basename(file).replace(/\.exe$/, '');
    const c = child(behaviour.ignoreKill);
    runs.push({ tool, args, child: c });
    if (tool === 'ffprobe') setTimeout(() => { c.stdout.write(probeJson); c.finish(0); }, 0);
    else if (tool === 'ffmpeg') behaviour.ffmpeg?.(c, args);
    else if (tool === 'yt-dlp') behaviour.ytdlp?.(c, args, ytdlpCount++);
    return c;
  };
  const directory = temp('runs');
  const engine = new Engine({ data: path.join(directory, 'data'), downloads: path.join(directory, 'out'), tools: directory, spawn: stub, ...options });
  const ytdlp = () => runs.filter(r => r.tool === 'yt-dlp');
  return { engine, runs, ytdlp, directory, out: path.join(directory, 'out') };
}
const workOfArgs = (args: string[]) => path.dirname(args[args.indexOf('--output') + 1]);
const fail = (message: string) => (c: any) => setTimeout(() => c.finish(1, message), 0);
const settled = (engine: Engine) => wait(() => (engine as any).active.size === 0);
const workFolders = (out: string) => fs.existsSync(out) ? fs.readdirSync(out).filter(n => n.startsWith('.mk-download-')) : [];

// ---- placing the finished file
test('placeFile: hard link then unlink; an existing name is never overwritten', async () => {
  const dir = temp('place'), work = temp('work');
  const make = (content: string) => { const f = path.join(work, `c${Math.random()}.mp4`); fs.writeFileSync(f, content); return f; };
  const first = make('one'); assert.equal(await placeFile(first, dir, 'Clip', 'mp4'), path.join(dir, 'Clip.mp4'));
  assert.ok(!fs.existsSync(first)); assert.equal(fs.readFileSync(path.join(dir, 'Clip.mp4'), 'utf8'), 'one');
  const second = make('two'); assert.equal(await placeFile(second, dir, 'Clip', 'mp4'), path.join(dir, 'Clip (1).mp4'));
  assert.equal(fs.readFileSync(path.join(dir, 'Clip.mp4'), 'utf8'), 'one');
});
test('placeFile is asynchronous: it returns a promise and uses no synchronous file call', async () => {
  const dir = temp('place'), work = temp('work'), link = fs.linkSync, rename = fs.renameSync, copy = fs.copyFileSync;
  const source = path.join(work, 'c.mp4'); fs.writeFileSync(source, 'data');
  const syncCall = () => { throw new Error('a synchronous file call'); };
  (fs as any).linkSync = syncCall; (fs as any).renameSync = syncCall; (fs as any).copyFileSync = syncCall;
  try { const pending = placeFile(source, dir, 'Clip', 'mp4'); assert.ok(pending instanceof Promise); assert.equal(await pending, path.join(dir, 'Clip.mp4')); }
  finally { (fs as any).linkSync = link; (fs as any).renameSync = rename; (fs as any).copyFileSync = copy; }
});
test('placeFile falls back to rename when hard links are refused, still without overwriting', async () => {
  const dir = temp('place'), work = temp('work'), original = fs.promises.link;
  fs.writeFileSync(path.join(dir, 'Clip.mp4'), 'existing');
  const source = path.join(work, 'c.mp4'); fs.writeFileSync(source, 'new');
  (fs.promises as any).link = async () => { throw Object.assign(new Error('no links'), { code: 'EPERM' }); };
  try { assert.equal(await placeFile(source, dir, 'Clip', 'mp4'), path.join(dir, 'Clip (1).mp4')); } finally { (fs.promises as any).link = original; }
  assert.ok(!fs.existsSync(source)); assert.equal(fs.readFileSync(path.join(dir, 'Clip.mp4'), 'utf8'), 'existing'); assert.equal(fs.readFileSync(path.join(dir, 'Clip (1).mp4'), 'utf8'), 'new');
});
test('placeFile falls back to a copy when neither link nor rename works', async () => {
  const dir = temp('place'), work = temp('work'), link = fs.promises.link, rename = fs.promises.rename;
  const source = path.join(work, 'c.mp4'); fs.writeFileSync(source, 'data');
  (fs.promises as any).link = async () => { throw Object.assign(new Error('x'), { code: 'EXDEV' }); };
  (fs.promises as any).rename = async () => { throw Object.assign(new Error('x'), { code: 'EXDEV' }); };
  try { assert.equal(await placeFile(source, dir, 'Clip', 'mp4'), path.join(dir, 'Clip.mp4')); } finally { (fs.promises as any).link = link; (fs.promises as any).rename = rename; }
  assert.equal(fs.readFileSync(path.join(dir, 'Clip.mp4'), 'utf8'), 'data');
});

// ---- resumable only with partial media
test('an unsupported link fails with nothing left behind and no Resume', async () => {
  const { engine, out } = rig({ ytdlp: fail('ERROR: Unsupported URL: https://site.test/x') });
  engine.enqueueDirect(request());
  await wait(() => engine.jobs[0].status === 'error'); await settled(engine);
  assert.ok(!engine.jobs[0].resumable);
  assert.deepEqual(workFolders(out), []);
  await engine.close();
});
test('a failure after partial data keeps the folder and offers Resume', async () => {
  const { engine, out } = rig({ ytdlp: (c, args) => setTimeout(() => { fs.writeFileSync(path.join(workOfArgs(args), 'source.mp4.part'), 'partial bytes'); c.finish(1, 'ERROR: HTTP Error 403: Forbidden'); }, 0) });
  engine.enqueueDirect(request());
  await wait(() => engine.jobs[0].status === 'error'); await settled(engine);
  assert.equal(engine.jobs[0].resumable, true);
  assert.equal(workFolders(out).length, 1);
  await engine.close();
});

// ---- stall watchdogs
test('a download with no progress fails with a plain sentence and frees the queue', async () => {
  const { engine, ytdlp } = rig({ ytdlp: (c, _args, index) => { if (index === 1) { setTimeout(() => c.finish(1, 'ERROR: HTTP Error 404'), 10); } } }, { downloadStallMs: 80 });
  engine.enqueueDirect(request());
  await wait(() => engine.jobs[0].status === 'error');
  assert.match(engine.jobs[0].error!, /stopped making progress/);
  await settled(engine);
  engine.enqueueDirect(request({ url: 'https://site.test/watch/2' }));
  await wait(() => ytdlp().length === 2);
  await engine.close();
});
test('a download that keeps making progress is not stalled', async () => {
  const { engine } = rig({ ytdlp: (c) => { let bytes = 0; const timer = setInterval(() => { bytes += 10; c.line(`MK:${JSON.stringify({ downloaded_bytes: bytes, total_bytes: 1000 })}`); }, 20); c.on('close', () => clearInterval(timer)); } }, { downloadStallMs: 100 });
  engine.enqueueDirect(request());
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal(engine.jobs[0].status, 'downloading');
  await engine.close();
});
test('a convert with no progress fails with a plain sentence and frees the converter', async () => {
  const ytdlp = (c: any, args: string[]) => setTimeout(() => { const file = path.join(workOfArgs(args), 'source.mp4'); fs.writeFileSync(file, 'x'.repeat(2000)); c.line(`FILE:${file}`); c.finish(0); }, 0);
  const { engine } = rig({ ytdlp, ffmpeg: () => { /* hangs, prints nothing */ } }, { convertStallMs: 80 });
  engine.enqueueDirect(request());
  await wait(() => engine.jobs[0].status === 'error');
  assert.match(engine.jobs[0].error!, /conversion stopped making progress/);
  assert.equal((engine as any).converting, false);
  await engine.close();
});
test('a convert is not stalled by the silent faststart pass after progress=end', async () => {
  const ytdlp = (c: any, args: string[]) => setTimeout(() => { const file = path.join(workOfArgs(args), 'source.mp4'); fs.writeFileSync(file, 'x'.repeat(2000)); c.line(`FILE:${file}`); c.finish(0); }, 0);
  const ffmpeg = (c: any, args: string[]) => setTimeout(() => {
    c.line('out_time_us=5000000'); c.line('progress=end');
    // ffmpeg prints nothing while +faststart rewrites the file: far longer than convertStallMs.
    setTimeout(() => { fs.writeFileSync(args[args.length - 1], 'y'.repeat(500)); c.finish(0); }, 400);
  }, 0);
  const { engine } = rig({ ytdlp, ffmpeg }, { convertStallMs: 80 });
  engine.enqueueDirect(request());
  await wait(() => ['done', 'error'].includes(engine.jobs[0].status));
  assert.equal(engine.jobs[0].status, 'done', engine.jobs[0].error ?? '');
  await engine.close();
});

// ---- permanent 4xx is not retried
test('permanent HTTP errors fail at once; temporary ones reconnect', async () => {
  for (const [message, status] of [['ERROR: unable to download video data: HTTP Error 404: Not Found', 'error'], ['ERROR: Unable to download webpage: HTTP Error 410: Gone', 'error'], ['ERROR: Unable to download webpage: HTTP Error 451', 'error'], ['ERROR: Unable to download webpage: HTTP Error 400: Bad Request', 'error'], ['ERROR: Unable to download webpage: HTTP Error 503: Service Unavailable', 'reconnecting'], ['ERROR: unable to download video data: HTTP Error 429: Too Many Requests', 'reconnecting'], ['ERROR: Unable to download webpage: HTTP Error 408: Request Timeout', 'reconnecting'], ['ERROR: Unable to download webpage: <urlopen error [Errno 11001] getaddrinfo failed>', 'reconnecting']] as const) {
    const { engine } = rig({ ytdlp: fail(message) }, { retryDelayMs: 100000 });
    engine.enqueueDirect(request());
    await wait(() => ['error', 'reconnecting'].includes(engine.jobs[0].status));
    assert.equal(engine.jobs[0].status, status, message);
    await engine.close();
  }
});

// ---- Outdated engine
test('an outdated-engine failure asks once and retries the job once when a newer engine arrived', async () => {
  const asked: string[] = [];
  const { engine, ytdlp } = rig({ ytdlp: fail('ERROR: [youtube] abc: nsig extraction failed: Some formats may be missing') }, { outdated: async (id: string) => { asked.push(id); return true; } });
  const id = engine.enqueueDirect(request());
  await wait(() => engine.jobs[0].status === 'error');
  assert.equal(ytdlp().length, 2); assert.deepEqual(asked, [id]);
  assert.match(engine.jobs[0].error!, /download engine needs an update/);
  assert.match(engine.jobs[0].detail!, /nsig extraction failed/);
  await engine.close();
});
test('an outdated-engine failure shows the plain sentence when no newer engine is found', async () => {
  const { engine, ytdlp } = rig({ ytdlp: fail('ERROR: [youtube] abc: Signature extraction failed') }, { outdated: async () => false });
  engine.enqueueDirect(request());
  await wait(() => engine.jobs[0].status === 'error');
  assert.equal(ytdlp().length, 1); assert.match(engine.jobs[0].error!, /cannot be read right now/); assert.doesNotMatch(engine.jobs[0].error!, /needs an update/);
  await engine.close();
});
test('a failure that is not an outdated engine never asks', async () => {
  let asked = 0;
  const { engine } = rig({ ytdlp: fail('ERROR: HTTP Error 403: Forbidden') }, { outdated: async () => { asked++; return true; } });
  engine.enqueueDirect(request());
  await wait(() => engine.jobs[0].status === 'error');
  assert.equal(asked, 0);
  await engine.close();
});
test('inspect retries once after an outdated-engine failure when a newer engine arrived', async () => {
  const raw = JSON.stringify({ id: '1', title: 'T', formats: [{ height: 720, vcodec: 'h264', acodec: 'aac' }] });
  const calls: string[] = [];
  const build = (answer: boolean) => {
    let n = 0;
    const stub: any = () => { const c = child(); const first = n++ === 0; setTimeout(() => { if (first) c.finish(1, 'ERROR: [youtube] a: Failed to extract any player response'); else { c.stdout.write(raw); c.finish(0); } }, 0); return c; };
    const directory = temp('inspect-outdated');
    return { get calls() { return n; }, engine: new Engine({ data: path.join(directory, 'd'), downloads: directory, tools: directory, spawn: stub, outdated: async id => { calls.push(id); return answer; } }) };
  };
  const yes = build(true);
  assert.equal((await yes.engine.inspect('https://site.test/1')).length, 1); assert.equal(yes.calls, 2);
  const no = build(false);
  await assert.rejects(no.engine.inspect('https://site.test/1'), /cannot be read right now/);
  assert.equal(no.calls, 1); assert.equal(calls.length, 2);
});

test('close gives up after its limit when a child ignores the kill', async () => {
  const { engine } = rig({ ytdlp: () => { /* never ends */ }, ignoreKill: true }, { closeTimeoutMs: 60 });
  engine.enqueueDirect(request());
  await wait(() => (engine as any).children.size === 1);
  const started = Date.now();
  await engine.close();
  assert.ok(Date.now() - started < 2000);
});

test('enqueue prunes the checked-link memory and caps the history', async () => {
  const { engine } = rig({ ytdlp: () => { /* stays open */ } });
  for (let i = 0; i < 250; i++) (engine as any).inspected.set(`u${i}|${i}`, { id: String(i) });
  for (let i = 0; i < 520; i++) engine.jobs.push({ jobId: `old${i}`, title: 't', status: i % 2 ? 'done' : 'error', url: 'u', format: 'mp4', quality: 0, directory: 'd', progress: 100, createdAt: '', id: 'i', heights: [], hasAudio: true, hasVideo: true, site: 's' } as any);
  engine.enqueueDirect(request());
  assert.ok((engine as any).inspected.size <= 200);
  assert.equal(engine.jobs.length, 500);
  assert.equal(engine.jobs[0].status !== 'done', true);
  await engine.close();
});

// ---- raw message under Details
test('a failed job keeps the plain sentence in error and the raw message in detail, and retry clears both', async () => {
  const { engine } = rig({ ytdlp: fail('ERROR: [site] abc: HTTP Error 403: Forbidden for https://cdn.test/v.mp4?token=SECRET') });
  engine.enqueueDirect(request({ cookies: '# Netscape HTTP Cookie File\n.site.test\tTRUE\t/\tTRUE\t0\tsid\tSECRETCOOKIE\n', userAgent: 'SECRETAGENT', referer: 'https://SECRETREF.test/' }));
  await wait(() => engine.jobs[0].status === 'error'); await settled(engine);
  const job = engine.jobs[0];
  assert.equal(job.error, 'The site blocked this request. Try again later or use another public link.');
  assert.match(job.detail!, /HTTP Error 403: Forbidden for https:\/\/cdn\.test\/v\.mp4/);
  for (const secret of ['SECRET', 'token=']) assert.ok(!job.detail!.includes(secret), secret);
  assert.ok(fs.readFileSync(path.join(engine.directory, '..', 'data', 'state.json'), 'utf8').includes('"detail"'));
  engine.retry(job.jobId, { cookies: '# Netscape HTTP Cookie File\n.site.test\tTRUE\t/\tTRUE\t0\tsid\tx\n' });
  assert.equal(job.error, undefined); assert.equal(job.detail, undefined);
  await engine.close();
});

// ---- remove a row, numbers instead of words
const finishedRun = (extra: (c: any) => void = () => {}) => ({
  ytdlp: (c: any, args: string[]) => setTimeout(() => { const source = path.join(workOfArgs(args), 'source.mp4'); fs.writeFileSync(source, 'x'.repeat(2048)); extra(c); c.line(`FILE:${source}`); c.finish(0); }, 0),
  ffmpeg: (c: any, args: string[]) => setTimeout(() => { fs.writeFileSync(args[args.length - 1], 'y'.repeat(5000)); c.finish(0); }, 0)
});
test('remove drops a finished row and its context but keeps the saved file', async () => {
  const { engine } = rig(finishedRun());
  const id = engine.enqueueDirect(request({ referer: 'https://site.test/' }));
  await wait(() => engine.jobs[0].status === 'done'); await settled(engine);
  const file = engine.jobs[0].file!;
  assert.ok(fs.existsSync(file));
  engine.remove(id);
  assert.equal(engine.jobs.length, 0);
  assert.ok(!(engine as any).contexts.has(id));
  assert.ok(fs.existsSync(file));
  assert.ok(!JSON.parse(fs.readFileSync(path.join(engine.directory, '..', 'data', 'state.json'), 'utf8')).jobs.length);
  await engine.close();
});
test('remove works on error, cancelled, interrupted and paused rows and deletes their work folder', async () => {
  for (const status of ['error', 'cancelled', 'interrupted', 'paused'] as const) {
    const { engine, out } = rig({ ytdlp: (c, args) => setTimeout(() => { fs.writeFileSync(path.join(workOfArgs(args), 'source.mp4.part'), 'partial'); c.finish(1, 'ERROR: HTTP Error 403: Forbidden'); }, 0) });
    const id = engine.enqueueDirect(request());
    await wait(() => engine.jobs[0].status === 'error'); await settled(engine);
    assert.equal(workFolders(out).length, 1, status);
    engine.jobs[0].status = status;
    engine.remove(id);
    assert.equal(engine.jobs.length, 0, status);
    assert.deepEqual(workFolders(out), [], status);
    await engine.close();
  }
});
test('remove refuses a running job and an unknown id changes nothing', async () => {
  const { engine, out } = rig({ ytdlp: (c, args) => { fs.writeFileSync(path.join(workOfArgs(args), 'source.mp4.part'), 'partial'); c.line('MK:{"downloaded_bytes":10,"total_bytes":100}'); } });
  const id = engine.enqueueDirect(request());
  await wait(() => engine.jobs[0].status === 'downloading');
  assert.throws(() => engine.remove(id), /Stop|wait|running/i);
  assert.equal(engine.jobs.length, 1);
  assert.equal(workFolders(out).length, 1);
  engine.remove('no-such-id');
  assert.equal(engine.jobs.length, 1);
  engine.cancel(id); await settled(engine);
  await engine.close();
});
test('a progress line gives numeric speed and time left, cleared when the run ends', async () => {
  let finish: () => void = () => {};
  const { engine } = rig({ ytdlp: (c, args) => { c.line('MK:{"downloaded_bytes":430,"total_bytes":1000,"speed":870400,"eta":181.2}'); finish = () => { const source = path.join(workOfArgs(args), 'source.mp4'); fs.writeFileSync(source, 'x'.repeat(2048)); c.line(`FILE:${source}`); c.finish(0); }; }, ffmpeg: finishedRun().ffmpeg });
  engine.enqueueDirect(request());
  await wait(() => engine.jobs[0].speedBps !== undefined);
  const job = engine.jobs[0];
  assert.equal(job.speedBps, 870400); assert.equal(job.etaSeconds, 182);
  assert.equal(job.speed, '0.8 MB/s'); assert.match(job.eta!, /182s left/);
  finish();
  await wait(() => job.status === 'done'); await settled(engine);
  assert.equal(job.speedBps, undefined); assert.equal(job.etaSeconds, undefined);
  await engine.close();
});
test('a finished job carries the size of the saved file, and it is persisted', async () => {
  const { engine } = rig(finishedRun());
  engine.enqueueDirect(request());
  await wait(() => engine.jobs[0].status === 'done'); await settled(engine);
  assert.equal(engine.jobs[0].bytes, fs.statSync(engine.jobs[0].file!).size);
  assert.equal(engine.jobs[0].bytes, 5000);
  const saved = JSON.parse(fs.readFileSync(path.join(engine.directory, '..', 'data', 'state.json'), 'utf8'));
  assert.equal(saved.jobs[0].bytes, 5000);
  await engine.close();
});
