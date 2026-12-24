import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { Engine } from '../electron/engine';
import { CodedError, normalizeMedia, pickEntries, probeVerdict, safeInfo, safeName } from '../electron/media';
import { ENGINE_TEXT, ENGINE_TEXT_AR } from '../electron/engine-text';
import { autoRows, nextAutoStart, resultKey, retryStarts } from '../src/format';

const goodProbe = JSON.stringify({ streams: [{ codec_type: 'video', codec_name: 'h264', pix_fmt: 'yuv420p', width: 320, height: 180 }, { codec_type: 'audio', codec_name: 'aac' }], format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', duration: '10' } });
const wait = async (ok: () => boolean, limit = 10000) => { const start = Date.now(); while (!ok()) { if (Date.now() - start > limit) throw new Error('Timed out'); await new Promise(r => setTimeout(r, 10)); } };
const pause = (ms: number) => new Promise(r => setTimeout(r, ms));
function child() {
  const c: any = new EventEmitter();
  c.stdout = new PassThrough(); c.stderr = new PassThrough();
  c.exitCode = null; c.signalCode = null; c.killed = 0;
  c.finish = (code: number, message = '') => { if (c.done) return; c.done = true; if (message) c.stderr.write(message); c.stdout.end(); c.stderr.end(); setTimeout(() => { c.exitCode = code; c.emit('close', code); }, 2); };
  c.kill = () => { c.killed++; c.finish(1); return true; };
  c.line = (line: string) => c.stdout.write(`${line}\n`);
  return c;
}
/** An engine on stand-in tools: `ytdlp` answers every yt-dlp run; a read (--dump-single-json) gets `raw` unless ytdlp handles it. */
function rig(raw: any, ytdlp: (c: any, args: string[]) => void, options: any = {}) {
  const runs: { tool: string; args: string[]; child: any }[] = [];
  const stub: any = (file: string, args: string[]) => {
    const tool = path.basename(file).replace(/\.exe$/, '');
    const c = child(); runs.push({ tool, args, child: c });
    if (tool === 'ffprobe') setTimeout(() => { c.stdout.write(goodProbe); c.finish(0); }, 0);
    else if (tool === 'ffmpeg') setTimeout(() => { c.line('out_time_us=5000000'); c.line('progress=end'); fs.writeFileSync(args[args.length - 1], 'y'.repeat(500)); c.finish(0); }, 0);
    else if (args.includes('--dump-single-json')) setTimeout(() => { c.stdout.write(JSON.stringify(raw)); c.finish(0); }, 0);
    else ytdlp(c, args);
    return c;
  };
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mk-edges-'));
  const engine = new Engine({ data: path.join(directory, 'data'), downloads: path.join(directory, 'out'), tools: directory, spawn: stub, retryDelayMs: 5, ...options });
  return { engine, runs, out: path.join(directory, 'out'), downloads: () => runs.filter(r => r.tool === 'yt-dlp' && !r.args.includes('--dump-single-json')) };
}
const writesSource = (c: any, args: string[]) => setTimeout(() => { const out = path.join(path.dirname(args[args.indexOf('--output') + 1]), 'source.mp4'); fs.writeFileSync(out, 'x'.repeat(2000)); c.line(`FILE:${out}`); c.finish(0); }, 0);
const plainVideo = { id: 'v', title: 'Clip', extractor_key: 'Youtube', formats: [{ url: 'https://cdn.test/a.mp4', ext: 'mp4', protocol: 'https', vcodec: 'h264', acodec: 'aac', height: 720 }] };

// ---- the normal download goes first; only yt-dlp's own refusal of the format it picked sends a job the safe way
test("an item with odd format names is not sent the safe way at check time; yt-dlp's normal download picks and saves it", async () => {
  const odd = { id: 'o', title: 'Odd', extractor_key: 'Generic', formats: [
    { format_id: 'lo', url: 'https://cdn.test/lo.IRZXSOY', ext: 'IRZXSOY', protocol: 'https', vcodec: 'h264', acodec: 'aac', height: 240 },
    { format_id: 'hi', url: 'https://cdn.test/hi.mp4', ext: 'mp4', protocol: 'https', vcodec: 'h264', acodec: 'aac', height: 1080 }] };
  const { engine, downloads } = rig(odd, writesSource);
  const [item] = await engine.inspect('https://snap.test/o');
  assert.equal((item as any).unsafeExt, undefined);
  engine.enqueue([{ media: item, format: 'mp4', quality: 1080 }]);
  await wait(() => ['done', 'error'].includes(engine.jobs[0].status));
  assert.equal(engine.jobs[0].status, 'done', engine.jobs[0].error ?? '');
  assert.equal(downloads().length, 1);
  const args = downloads()[0].args;
  assert.ok(!args.includes('--load-info-json') && args.includes('https://snap.test/o'));
  assert.ok(!args.some(a => /allow-unsafe-ext|compat-options/.test(a)));
  await engine.close();
});
test('a refused extension goes the safe way once, with no engine-update question and the guard still on', async () => {
  const odd = { id: 's', title: 'Spot', extractor_key: 'Generic', formats: [{ format_id: '0', url: 'https://cdn.test/s.IRZXSOY', ext: 'IRZXSOY', protocol: 'https', vcodec: 'h264', acodec: 'aac', height: 720 }] };
  let asked = 0;
  const refusal = "ERROR: The extracted extension ('IRZXSOY') is unusual and will be skipped for safety reasons. If you believe this is an error, please report this issue on  https://github.com/yt-dlp/yt-dlp/issues?q= , filling out the appropriate issue template.";
  const { engine, downloads } = rig(odd, (c, args) => args.includes('--load-info-json') ? writesSource(c, args) : void setTimeout(() => c.finish(1, refusal), 0), { outdated: async () => { asked++; return false; } });
  const [item] = await engine.inspect('https://snap.test/s');
  engine.enqueue([{ media: item, format: 'mp4', quality: 720 }]);
  await wait(() => ['done', 'error'].includes(engine.jobs[0].status));
  assert.equal(engine.jobs[0].status, 'done', engine.jobs[0].error ?? '');
  assert.deepEqual(downloads().map(d => d.args.includes('--load-info-json')), [false, true]);
  assert.equal(asked, 0);
  assert.ok(downloads().every(d => !d.args.some(a => /allow-unsafe-ext|compat-options/.test(a))));
  await engine.close();
});

// ---- the rewritten info never sends yt-dlp back to the page
test('safeInfo leaves out webpage_url and original_url', () => {
  const raw = { id: 's', title: 'S', webpage_url: 'https://snap.test/s', original_url: 'https://snap.test/s?x', formats: [{ url: 'https://cdn.test/a.IRZXSOY', ext: 'IRZXSOY', protocol: 'https', vcodec: 'h264', acodec: 'aac' }] };
  const safe = safeInfo(raw, { allowPrivate: false, allowCookies: false });
  assert.ok(!('webpage_url' in safe) && !('original_url' in safe));
  assert.ok(!JSON.stringify(safe).includes('snap.test'));
});

// ---- playlist items are selected by their real place
test('a missing earlier entry does not shift which item downloads', () => {
  const page = { _type: 'playlist', extractor_key: 'Generic', webpage_url: 'https://p.test/', entries: [null, { id: 'b', url: 'blob-b', formats: [] }, { id: 'c', url: 'blob-c', formats: [] }] };
  assert.deepEqual(pickEntries(page, 'https://p.test/').map(p => [p.entry.id, p.index]), [['b', 2], ['c', 3]]);
  const numbered = { ...page, entries: [{ id: 'b', url: 'blob-b', playlist_index: 4, formats: [] }, { id: 'c', url: 'blob-c', playlist_index: 7, formats: [] }] };
  assert.deepEqual(pickEntries(numbered, 'https://p.test/').map(p => p.index), [4, 7]);
  const social = { _type: 'playlist', extractor: 'twitter', extractor_key: 'Twitter', entries: [null, { id: 'b' }, undefined, { id: 'd' }] };
  assert.deepEqual(pickEntries(social, 'https://x.test/s').map(p => p.index), [2, 4]);
  const multi = { entries: [null, { id: 'b' }] };
  assert.deepEqual(pickEntries(multi, 'https://x.test/s').map(p => p.index), [2]);
});

// ---- superscript COM and LPT names are reserved on Windows too
test('COM¹-³ and LPT¹-³ are reserved names', () => {
  for (const name of ['COM¹', 'com²', 'COM³', 'LPT¹', 'lpt²', 'LPT³', 'COM¹.mp4']) assert.ok(safeName(name).startsWith('Media_'), name);
  assert.equal(safeName('COM¹ song'), 'COM¹ song');
});

// ---- Pause or Cancel during a yt-dlp self-update wins
for (const action of ['pause', 'cancel'] as const) {
  test(`${action} while the engine updates itself is honoured, and no retry follows`, async () => {
    let answer!: (newer: boolean) => void;
    let asked = false;
    const outdated = () => { asked = true; return new Promise<boolean>(resolve => { answer = resolve; }); };
    const { engine, downloads } = rig(plainVideo, c => setTimeout(() => c.finish(1, 'ERROR: [youtube] v: Unable to extract player response; connection reset'), 0), { outdated });
    const [item] = await engine.inspect('https://snap.test/v');
    engine.enqueue([{ media: item, format: 'mp4', quality: 720 }]);
    await wait(() => asked);
    const id = engine.jobs[0].jobId;
    engine[action](id);
    answer(action === 'pause');
    await pause(80);
    assert.equal(engine.jobs[0].status, action === 'pause' ? 'paused' : 'cancelled');
    assert.equal(downloads().length, 1);
    await engine.close();
  });
}

// ---- the final save is a commit point
test('Pause and Cancel are refused while the final file is saved, in the person\'s language, and the job ends Done', async () => {
  assert.ok(ENGINE_TEXT['job-saving'] && ENGINE_TEXT_AR['job-saving']);
  const original = fs.promises.link;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let saving = false;
  (fs.promises as any).link = async (...args: any[]) => { saving = true; await gate; return (original as any).apply(fs.promises, args); };
  try {
    let lang: 'en' | 'ar' = 'en';
    const { engine, out } = rig(plainVideo, writesSource, { lang: () => lang });
    const [item] = await engine.inspect('https://snap.test/v');
    engine.enqueue([{ media: item, format: 'mp4', quality: 720 }]);
    await wait(() => saving);
    const id = engine.jobs[0].jobId;
    assert.throws(() => engine.pause(id), (e: any) => e.message === ENGINE_TEXT['job-saving']);
    assert.throws(() => engine.cancel(id), (e: any) => e.message === ENGINE_TEXT['job-saving']);
    lang = 'ar';
    assert.throws(() => engine.pause(id), (e: any) => e.message === ENGINE_TEXT_AR['job-saving']);
    assert.throws(() => engine.cancel(id), (e: any) => e.message === ENGINE_TEXT_AR['job-saving']);
    release();
    await wait(() => ['done', 'error'].includes(engine.jobs[0].status));
    assert.equal(engine.jobs[0].status, 'done');
    assert.ok(engine.jobs[0].file && fs.existsSync(engine.jobs[0].file));
    assert.equal(fs.readdirSync(out).length, 1);
    // After the save, Cancel is a no-op on a done row as before.
    assert.doesNotThrow(() => engine.cancel(id));
    await engine.close();
  } finally { (fs.promises as any).link = original; release(); }
});

// ---- a failed taskkill does not leave the tool running
for (const failure of ['exit', 'error'] as const) {
  test(`Windows: when taskkill ${failure === 'exit' ? 'exits with an error' : 'cannot start'}, the tool is ended directly`, { skip: process.platform !== 'win32' }, async () => {
    const killers: string[][] = [];
    const taskkill: any = (_file: string, args: string[]) => {
      killers.push(args);
      const k: any = new EventEmitter();
      setTimeout(() => failure === 'exit' ? k.emit('exit', 1) : k.emit('error', new Error('spawn taskkill ENOENT')), 0);
      return k;
    };
    const warn = console.warn; const warned: string[] = []; console.warn = (m: string) => { warned.push(m); };
    try {
      let tool: any;
      const { engine } = rig(plainVideo, c => { c.pid = 424242; tool = c; c.line('MK:{"downloaded_bytes":1}'); }, { taskkill });
      const [item] = await engine.inspect('https://snap.test/v');
      engine.enqueue([{ media: item, format: 'mp4', quality: 720 }]);
      await wait(() => Boolean(tool));
      engine.cancel(engine.jobs[0].jobId);
      await wait(() => tool.killed > 0);
      assert.deepEqual(killers, [['/pid', '424242', '/t', '/f']]);
      assert.ok(warned.some(m => /taskkill/.test(m)));
      assert.equal(engine.jobs[0].status, 'cancelled');
      await engine.close();
    } finally { console.warn = warn; }
  });
}
test('Windows: when taskkill works the tool is not killed twice', { skip: process.platform !== 'win32' }, async () => {
  let tool: any;
  const taskkill: any = () => { const k: any = new EventEmitter(); setTimeout(() => { tool.finish(1); k.emit('exit', 0); }, 0); return k; };
  const { engine } = rig(plainVideo, c => { c.pid = 424243; tool = c; }, { taskkill });
  const [item] = await engine.inspect('https://snap.test/v');
  engine.enqueue([{ media: item, format: 'mp4', quality: 720 }]);
  await wait(() => Boolean(tool));
  engine.cancel(engine.jobs[0].jobId);
  await wait(() => tool.exitCode !== null);
  await pause(20);
  assert.equal(tool.killed, 0);
  await engine.close();
});

// ---- auto-download skips removed results and starts the rest
test('nextAutoStart skips removed results and never stops early', () => {
  const keys = ['d1', 'd1-1', 'd1-2'];
  const started = (removed: Set<string>) => { const out: string[] = []; for (let i = nextAutoStart(keys, 0, removed); i >= 0; i = nextAutoStart(keys, i + 1, removed)) out.push(keys[i]); return out; };
  assert.deepEqual(started(new Set()), keys);
  assert.deepEqual(started(new Set(['d1'])), ['d1-1', 'd1-2']);
  assert.deepEqual(started(new Set(['d1-1'])), ['d1', 'd1-2']);
  assert.deepEqual(started(new Set(keys)), []);
  // A row removed while an earlier one is starting is checked at its turn.
  const removed = new Set<string>(); const out: string[] = [];
  for (let i = nextAutoStart(keys, 0, removed); i >= 0; i = nextAutoStart(keys, i + 1, removed)) { out.push(keys[i]); if (i === 0) removed.add('d1-2'); }
  assert.deepEqual(out, ['d1', 'd1-1']);
});

// ---- auto-download shows and starts one list; a row removed earlier never comes back
test('autoRows keeps the checked row and drops results removed earlier, and the auto loop starts exactly what is shown', () => {
  // Auto mode, 3 results; the third row was removed, the first failed and is retried: Retry rebuilds the same keys.
  const ready = [{ key: 'd1' }, { key: 'd1-1' }, { key: 'd1-2' }];
  const removed = new Set(['d1-2']);
  const shown = autoRows(ready, 'd1', removed);
  assert.deepEqual(shown.map(r => r.key), ['d1', 'd1-1']);
  const keys = shown.map(r => r.key); const started: string[] = [];
  for (let i = nextAutoStart(keys, 0, removed); i >= 0; i = nextAutoStart(keys, i + 1, removed)) started.push(keys[i]);
  assert.deepEqual(started, keys);
  // Nothing removed: everything shows.
  assert.deepEqual(autoRows(ready, 'd1', new Set()).map(r => r.key), ['d1', 'd1-1', 'd1-2']);
});

// ---- real ffprobe answers (tests/fixtures/probes.json; recorded with ffprobe 4.0.2, same verdicts on 6.1.1)
const PROBES = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'probes.json'), 'utf8'));
const notMedia = (probe: any, opts: any = {}) => assert.throws(() => probeVerdict(probe, opts), (e: any) => e instanceof CodedError && e.code === 'not-media' && e.message === ENGINE_TEXT['not-media']);
test('only a stream with a sign it is endless (icy-* tags, mpjpeg) is refused for having no duration and no size', () => {
  notMedia(PROBES['icy-ogg-stream']);
  notMedia({ streams: [{ codec_type: 'video', codec_name: 'mjpeg', width: 640, height: 480 }], format: { format_name: 'mpjpeg' } });
  const webm = probeVerdict(PROBES['webm-no-duration'], {});
  assert.ok(webm.video && webm.audio); assert.equal(webm.duration, 0);
  assert.equal(probeVerdict(PROBES['mp3-file'], {}).audio.codec_name, 'mp3');
  // yt-dlp's own duration or a live flag still let an endless-looking stream through.
  assert.equal(probeVerdict(PROBES['icy-ogg-stream'], { knownDuration: 120 }).duration, 120);
  assert.doesNotThrow(() => probeVerdict(PROBES['icy-ogg-stream'], { live: true }));
});
test('finite files a server sends chunked (ffprobe 4.0.2 gives no duration and no size) are kept as unknown length', () => {
  for (const name of ['mp3-finite-pipe', 'chunked-wav', 'chunked-ogg-opus', 'chunked-ogg-vorbis', 'chunked-webm-recorder', 'octet-mp3']) {
    const verdict = probeVerdict(PROBES[name], {});
    assert.ok(verdict.audio, name); assert.equal(verdict.duration, 0, name);
  }
  // A TS VOD sent chunked is mpegts with no duration: kept (mpegts alone is no sign of an endless stream).
  const ts = probeVerdict(PROBES['chunked-ts-vod'], {});
  assert.ok(ts.video && ts.audio);
  assert.ok(probeVerdict({ streams: [{ codec_type: 'video', codec_name: 'h264', width: 1280, height: 720 }, { codec_type: 'audio', codec_name: 'aac', sample_rate: '48000' }], format: { format_name: 'mpegts' } }, {}).video);
});
test('a stream whose parameters ffprobe 4.0.2 did not reach keeps its known codec when the file has a duration and other streams are real', () => {
  // A TS that starts mid-GOP: h264 0x0 next to real AAC. Still a video, never turned into an MP3.
  const midgop = probeVerdict(PROBES['ts-midgop'], {});
  assert.equal(midgop.video?.codec_name, 'h264'); assert.equal(midgop.audio?.codec_name, 'aac');
  // A TS whose audio starts late: aac at rate 0 next to real video. Still has sound.
  const late = probeVerdict(PROBES['ts-late-audio'], {});
  assert.equal(late.video?.codec_name, 'h264'); assert.equal(late.audio?.codec_name, 'aac');
  // With no duration, an empty stream next to a real one is still dropped.
  const noDuration = probeVerdict({ streams: [{ codec_type: 'video', codec_name: 'h264', width: 0, height: 0 }, { codec_type: 'audio', codec_name: 'aac', sample_rate: '44100' }], format: { format_name: 'mpegts', size: '900' } }, {});
  assert.equal(noDuration.video, undefined); assert.ok(noDuration.audio);
});
test('text read as video, single pictures of every image demuxer and streams without codec parameters are not media', () => {
  for (const name of ['tty-text', 'pcx-picture', 'pbm-picture', 'dpx-picture', 'ts-tables-only']) notMedia(PROBES[name]);
  const picture = (format_name: string) => ({ streams: [{ codec_type: 'video', codec_name: 'x', width: 8, height: 8 }], format: { format_name, size: '100', duration: '5' } });
  // Every single-image demuxer ffprobe 6.1.1 -formats lists.
  for (const name of ['bmp_pipe', 'dds_pipe', 'dpx_pipe', 'exr_pipe', 'image2', 'image2pipe', 'j2k_pipe', 'jpeg_pipe', 'jpegls_pipe', 'pam_pipe', 'pbm_pipe', 'pcx_pipe', 'pgm_pipe', 'pgmyuv_pipe', 'pictor_pipe', 'png_pipe', 'ppm_pipe', 'psd_pipe', 'qdraw_pipe', 'sgi_pipe', 'sunrast_pipe', 'svg_pipe', 'tiff_pipe', 'xpm_pipe', 'alias_pix', 'brender_pix', 'ico']) notMedia(picture(name), {});
  // webp_pipe, gif and apng can move: they pass only with frames or a real duration (their own test), a still one does not.
  notMedia({ streams: [{ codec_type: 'video', codec_name: 'webp', width: 8, height: 8 }], format: { format_name: 'webp_pipe', size: '100' } });
  for (const name of ['tty', 'bin', 'xbin', 'adf', 'idf']) notMedia({ streams: [{ codec_type: 'video', codec_name: 'ansi', width: 640, height: 400 }], format: { format_name: name, duration: '9', size: '900' } });
  // Zero-sized video or zero-rate audio is not a stream.
  notMedia({ streams: [{ codec_type: 'video', codec_name: 'h264', width: 0, height: 0 }, { codec_type: 'audio', codec_name: 'aac', sample_rate: '0' }], format: { format_name: 'mov,mp4', duration: '5' } });
  // No duration and one reported video frame: a picture; with sound, the sound is kept.
  notMedia({ streams: [{ codec_type: 'video', codec_name: 'h264', width: 64, height: 64, nb_frames: '1' }], format: { format_name: 'mov,mp4', size: '900' } });
  const withSound = probeVerdict({ streams: [{ codec_type: 'video', codec_name: 'h264', width: 64, height: 64, nb_frames: '1' }, { codec_type: 'audio', codec_name: 'aac', sample_rate: '44100' }], format: { format_name: 'mov,mp4', size: '900' } }, {});
  assert.equal(withSound.video, undefined); assert.ok(withSound.audio);
  assert.ok(probeVerdict({ streams: [{ codec_type: 'video', codec_name: 'h264', width: 64, height: 64, nb_frames: '40' }], format: { format_name: 'mov,mp4', size: '900' } }, {}).video);
  // Animated pictures and ordinary media still pass.
  assert.ok(probeVerdict({ streams: [{ codec_type: 'video', codec_name: 'gif', width: 50, height: 50, nb_frames: '12' }], format: { format_name: 'gif', size: '900' } }, {}).video);
  assert.ok(probeVerdict({ streams: [{ codec_type: 'video', codec_name: 'h264', width: 64, height: 64 }], format: { format_name: 'mov,mp4', duration: '3' } }, {}).video);
});

// ---- a tool that ignores the kill is ended directly, and one that survives that is reported
test('Windows: a tool still running after the kill wait is ended directly', { skip: process.platform !== 'win32' }, async () => {
  let tool: any;
  // taskkill "works" but the tool stays.
  const taskkill: any = () => { const k: any = new EventEmitter(); setTimeout(() => k.emit('exit', 0), 0); return k; };
  const warn = console.warn; console.warn = () => {};
  try {
    const { engine } = rig(plainVideo, c => { c.pid = 424244; tool = c; }, { taskkill, killWaitMs: 40 });
    const [item] = await engine.inspect('https://snap.test/v');
    engine.enqueue([{ media: item, format: 'mp4', quality: 720 }]);
    await wait(() => Boolean(tool));
    engine.cancel(engine.jobs[0].jobId);
    await pause(15);
    assert.equal(tool.killed, 0);
    await wait(() => tool.killed > 0);
    await wait(() => tool.exitCode !== null);
    assert.equal(engine.jobs[0].status, 'cancelled');
    assert.notEqual(engine.jobs[0].error, ENGINE_TEXT['job-stop-failed']);
    await engine.close();
  } finally { console.warn = warn; }
});
test('Windows: a tool that survives even the direct kill is reported on its job', { skip: process.platform !== 'win32' }, async () => {
  let tool: any;
  const taskkill: any = () => { const k: any = new EventEmitter(); setTimeout(() => k.emit('exit', 0), 0); return k; };
  const warn = console.warn, error = console.error; const errors: string[] = []; console.warn = () => {}; console.error = (m: string) => { errors.push(m); };
  try {
    const { engine } = rig(plainVideo, c => { c.pid = 424245; tool = c; c.kill = () => { c.killed++; return true; }; }, { taskkill, killWaitMs: 30, closeTimeoutMs: 50 });
    const [item] = await engine.inspect('https://snap.test/v');
    engine.enqueue([{ media: item, format: 'mp4', quality: 720 }]);
    await wait(() => Boolean(tool));
    engine.cancel(engine.jobs[0].jobId);
    await wait(() => engine.jobs[0].error === ENGINE_TEXT['job-stop-failed']);
    assert.equal(tool.killed, 1);
    assert.ok(errors.some(m => /could not be stopped/.test(m)));
    tool.finish(1);
    await engine.close();
  } finally { console.warn = warn; console.error = error; }
});
test('a recording\'s Stop keeps the full wait: a tool that exits within it is never killed directly and its file is saved', { skip: process.platform !== 'win32' }, async () => {
  let tool: any;
  const taskkill: any = () => { const k: any = new EventEmitter(); setTimeout(() => k.emit('exit', 0), 0); return k; };
  const { engine } = rig(plainVideo, (c, args) => { c.pid = 424246; tool = c; c.work = path.dirname(args[args.indexOf('--output') + 1]); }, { taskkill, killWaitMs: 300 });
  engine.enqueueDirect({ url: 'https://snap.test/l', format: 'mp4', quality: 0, live: true } as any);
  await wait(() => Boolean(tool) && engine.jobs[0].status === 'downloading');
  engine.stop(engine.jobs[0].jobId);
  // The recorder finishes its file after the kill, well inside the wait.
  await pause(100);
  fs.writeFileSync(path.join(tool.work, 'source.mp4'), 'x'.repeat(4000));
  tool.finish(1);
  await wait(() => ['done', 'error'].includes(engine.jobs[0].status));
  assert.equal(engine.jobs[0].status, 'done', engine.jobs[0].error ?? '');
  assert.equal(tool.killed, 0);
  await pause(300);
  assert.equal(tool.killed, 0);
  await engine.close();
});

// ---- Retry on a failed start restarts its own media; auto results are keyed by what they are, not where they sit
test('Retry on a row that holds checked media starts it again; a row without media (a failed check) checks again', () => {
  assert.equal(retryStarts({ media: { url: 'https://x.test/p', id: '2' } }), true);
  assert.equal(retryStarts({}), false);
});
test('auto results keyed by url|id|playlistIndex: a removed or already-started result is never shown or started again, whatever its position', () => {
  const m = (id: string, playlistIndex?: number) => ({ url: 'https://x.test/post', id, ...(playlistIndex ? { playlistIndex } : {}) });
  const row = (key: string, media: any) => ({ key, rid: resultKey('d1', media), media });
  // First check: videos 1, 2, 3. Video 2 was removed, video 3 already started.
  const handled = new Set([resultKey('d1', m('v2', 2)), resultKey('d1', m('v3', 3))]);
  // The page is checked again and lists the results in another order: the positions no longer match.
  const again = [row('d1', m('v3', 3)), row('d1-1', m('v1', 1)), row('d1-2', m('v2', 2))];
  const shown = autoRows(again, 'd1', new Set(), handled);
  assert.deepEqual(shown.map(r => r.media.id), ['v1']);
  const ids = shown.map(r => r.rid); const started: string[] = [];
  for (let i = nextAutoStart(ids, 0, handled); i >= 0; i = nextAutoStart(ids, i + 1, handled)) started.push(shown[i].media.id);
  assert.deepEqual(started, ['v1']);
  // The same media pasted again is a new row with its own key: it still starts.
  assert.notEqual(resultKey('d2', m('v3', 3)), resultKey('d1', m('v3', 3)));
  assert.equal(autoRows([row('d2', m('v3', 3))].map(r => ({ ...r, rid: resultKey('d2', r.media) })), 'd2', new Set(), handled).length, 1);
  // Ids and playlist places tell results of one page apart.
  assert.notEqual(resultKey('d1', m('a', 1)), resultKey('d1', m('a', 2)));
});
