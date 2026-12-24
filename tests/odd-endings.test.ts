import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { Engine } from '../electron/engine';
import { downloadArgs, friendlyError, normalizeMedia, safeInfo } from '../electron/media';
import { ENGINE_TEXT } from '../electron/engine-text';

const goodProbe = JSON.stringify({ streams: [{ codec_type: 'video', codec_name: 'h264', pix_fmt: 'yuv420p', width: 320, height: 180 }, { codec_type: 'audio', codec_name: 'aac' }], format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', duration: '10' } });
const wait = async (ok: () => boolean, limit = 10000) => { const start = Date.now(); while (!ok()) { if (Date.now() - start > limit) throw new Error('Timed out'); await new Promise(r => setTimeout(r, 10)); } };
function child() {
  const c: any = new EventEmitter();
  c.stdout = new PassThrough(); c.stderr = new PassThrough();
  c.finish = (code: number, message = '') => { if (c.done) return; c.done = true; if (message) c.stderr.write(message); c.stdout.end(); c.stderr.end(); setTimeout(() => c.emit('close', code), 2); };
  c.kill = () => c.finish(1);
  c.line = (line: string) => c.stdout.write(`${line}\n`);
  return c;
}
function rig(ytdlp: (c: any, args: string[]) => void, options: any = {}) {
  const runs: { tool: string; args: string[] }[] = [];
  const stub: any = (file: string, args: string[]) => {
    const tool = path.basename(file).replace(/\.exe$/, '');
    const c = child(); runs.push({ tool, args });
    if (tool === 'ffprobe') setTimeout(() => { c.stdout.write(goodProbe); c.finish(0); }, 0);
    else if (tool === 'ffmpeg') setTimeout(() => { c.line('out_time_us=5000000'); c.line('progress=end'); fs.writeFileSync(args[args.length - 1], 'y'.repeat(500)); c.finish(0); }, 0);
    else ytdlp(c, args);
    return c;
  };
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mk-oddext-'));
  const engine = new Engine({ data: path.join(directory, 'data'), downloads: path.join(directory, 'out'), tools: directory, spawn: stub, ...options });
  return { engine, runs, out: path.join(directory, 'out'), ytdlp: () => runs.filter(r => r.tool === 'yt-dlp') };
}
const after = (args: string[], flag: string) => args[args.indexOf(flag) + 1];
const done = async (engine: Engine) => { await wait(() => engine.jobs.length > 0 && ['done', 'error'].includes(engine.jobs[0].status)); };
const info = (ext: string, extra: any = {}) => ({ id: 's', title: 'Spotlight', extractor_key: 'HTML5MediaEmbed', webpage_url: 'https://snap.test/s', ext, formats: [{ format_id: '0', url: 'https://cdn.test/v/a.IRZXSOY?x=1', ext, protocol: 'https', vcodec: 'h264', acodec: 'aac', height: 720, http_headers: { 'User-Agent': 'UA' }, ...extra }] });

const REFUSAL = "ERROR: The extracted extension ('IRZXSOY') is unusual and will be skipped for safety reasons. If you believe this is an error, please report this issue on  https://github.com/yt-dlp/yt-dlp/issues?q= , filling out the appropriate issue template.";
/** A yt-dlp stand-in: reads answer `raw`; a normal download of an odd-named format is refused the way yt-dlp's guard refuses it; a download from --load-info-json records the file it was given and writes source.mp4. */
function stand(raw: any, seen: { loaded?: any; template?: string; guardOff?: boolean } = {}) {
  return (c: any, args: string[]) => {
    if (args.includes('--dump-single-json')) { setTimeout(() => { c.stdout.write(JSON.stringify(raw)); c.finish(0); }, 0); return; }
    seen.guardOff = args.some(a => /allow-unsafe-ext|compat-options/.test(a));
    const file = args.includes('--load-info-json') ? after(args, '--load-info-json') : undefined;
    if (!file && raw.formats?.some((f: any) => /IRZXSOY/.test(f.ext))) { setTimeout(() => c.finish(1, REFUSAL), 0); return; }
    if (file) seen.loaded = JSON.parse(fs.readFileSync(file, 'utf8'));
    seen.template = after(args, '--output');
    setTimeout(() => { const out = path.join(path.dirname(seen.template!), 'source.mp4'); fs.writeFileSync(out, 'x'.repeat(2000)); c.line(`FILE:${out}`); c.finish(0); }, 0);
  };
}

test("an item whose formats carry both codecs is not flagged at check time: yt-dlp's normal download decides", () => {
  const [odd] = normalizeMedia(info('IRZXSOY'), 'https://snap.test/s');
  assert.equal((odd as any).unsafeExt, undefined);
  const [ok] = normalizeMedia(info('mp4'), 'https://snap.test/s');
  assert.equal((ok as any).unsafeExt, undefined);
});

test('safeInfo rewrites the extension to one our code picks', () => {
  const safe = safeInfo(info('IRZXSOY'), { allowPrivate: false, allowCookies: false });
  assert.equal(safe.ext, 'mp4');
  assert.deepEqual(safe.formats.map((f: any) => f.ext), ['mp4']);
  const audio = safeInfo(info('weird', { vcodec: 'none' }), { allowPrivate: false, allowCookies: false });
  assert.equal(audio.formats[0].ext, 'm4a');
});

test('hostile extensions never reach any value of the rewritten info', () => {
  for (const ext of ['exe', 'bat', 'mp4:evil', '..\\x.bat', 'jpg/../../x', '../../Desktop/x']) {
    const raw = info(ext, { video_ext: ext, audio_ext: ext, container: ext, filename: `${ext}`, _filename: ext, requested_downloads: [{ ext }] });
    (raw as any).requested_downloads = [{ ext }]; (raw as any).video_ext = ext; (raw as any)._filename = ext;
    const text = JSON.stringify(safeInfo(raw, { allowPrivate: false, allowCookies: false }));
    assert.ok(!text.includes(ext.replace(/\\/g, '\\\\')) && !/\.\.|\.exe|\.bat/.test(text.replace(/https:\/\/cdn\.test[^"]*/g, '')), `${ext} leaked: ${text}`);
  }
});

test('private or non-http media addresses are refused', () => {
  assert.throws(() => safeInfo(info('X', { url: 'http://192.168.1.5/v.X' }), { allowPrivate: false, allowCookies: false }));
  assert.throws(() => safeInfo(info('X', { url: 'http://localhost/v.X' }), { allowPrivate: false, allowCookies: false }));
  assert.throws(() => safeInfo(info('X', { url: 'file:///C:/Windows/x.X' }), { allowPrivate: false, allowCookies: false }));
  assert.throws(() => safeInfo(info('X', { protocol: 'm3u8_native' }), { allowPrivate: false, allowCookies: false }));
});

test('cookie headers are dropped unless the job had cookies', () => {
  const raw = info('X', { http_headers: { Cookie: 'a=b', 'User-Agent': 'UA', 'X-Bad': 'a\r\nb' } });
  assert.deepEqual(safeInfo(raw, { allowPrivate: false, allowCookies: false }).formats[0].http_headers, { 'User-Agent': 'UA' });
  assert.equal(safeInfo(raw, { allowPrivate: false, allowCookies: true }).formats[0].http_headers.Cookie, 'a=b');
});

test('downloadArgs loads the info file and keeps the guard on', () => {
  const job: any = { url: 'https://snap.test/s', format: 'mp4', quality: 720, unsafeExt: true };
  const args = downloadArgs(['--x'], job, 'W', undefined, 'W/info.json');
  assert.equal(after(args, '--load-info-json'), 'W/info.json');
  assert.ok(!args.includes('https://snap.test/s') && !args.some(a => /compat-options|allow-unsafe/.test(a)));
  assert.ok(downloadArgs(['--x'], { ...job, unsafeExt: undefined }, 'W').includes('https://snap.test/s'));
});

test('an odd-extension job that yt-dlp refuses downloads through a rewritten info file and saves only our own name', async () => {
  const seen: any = {};
  const { engine, ytdlp, out } = rig(stand(info('IRZXSOY'), seen));
  const [item] = await engine.inspect('https://snap.test/s');
  engine.enqueue([{ media: item, format: 'mp4', quality: 720 }]);
  await done(engine);
  assert.equal(engine.jobs[0].status, 'done', engine.jobs[0].error ?? '');
  assert.equal(seen.loaded.ext, 'mp4'); assert.equal(seen.loaded.formats[0].ext, 'mp4');
  assert.equal(seen.guardOff, false);
  assert.ok(ytdlp().every(r => !r.args.some(a => /compat-options|allow-unsafe/.test(a))));
  const files = fs.readdirSync(out);
  assert.deepEqual(files, ['Spotlight.mp4']);
  await engine.close();
});

test('an odd-extension job that fails leaves nothing in the folder', async () => {
  const { engine, out } = rig((c, args) => {
    if (args.includes('--dump-single-json') || !args.includes('--load-info-json')) return stand(info('IRZXSOY'))(c, args);
    fs.writeFileSync(path.join(path.dirname(after(args, '--output')), 'source.mp4.part'), 'x'.repeat(100));
    setTimeout(() => c.finish(1, 'ERROR: HTTP Error 404: Not Found'), 0);
  });
  const [item] = await engine.inspect('https://snap.test/s');
  engine.enqueue([{ media: item, format: 'mp4', quality: 720 }]);
  await done(engine);
  assert.equal(engine.jobs[0].status, 'error');
  assert.deepEqual(fs.readdirSync(out), []);
  await engine.close();
});

test('a media address on the LAN in the job read is refused and nothing is downloaded', async () => {
  let reads = 0, downloads = 0;
  const { engine, out } = rig((c, args) => {
    if (args.includes('--dump-single-json')) { reads++; if (reads === 1) return stand(info('IRZXSOY'))(c, args); return stand(info('IRZXSOY', { url: 'http://192.168.0.9/v.IRZXSOY' }))(c, args); }
    if (!args.includes('--load-info-json')) return stand(info('IRZXSOY'))(c, args);
    downloads++; c.finish(1);
  });
  const [item] = await engine.inspect('https://snap.test/s');
  engine.enqueue([{ media: item, format: 'mp4', quality: 720 }]);
  await done(engine);
  assert.equal(engine.jobs[0].status, 'error');
  assert.equal(downloads, 0);
  assert.deepEqual(fs.readdirSync(out), []);
  await engine.close();
});

test('a job that was not flagged and hits the guard is retried once through the safe path', async () => {
  let loads = 0;
  const { engine, out } = rig((c, args) => {
    if (args.includes('--dump-single-json')) return stand(info('IRZXSOY'))(c, args);
    if (!args.includes('--load-info-json')) return void setTimeout(() => c.finish(1, "ERROR: The extracted extension ('IRZXSOY') is unusual and will be skipped for safety reasons."), 0);
    loads++; return stand(info('IRZXSOY'))(c, args);
  });
  const id = engine.enqueueDirect({ url: 'https://snap.test/s', format: 'mp4', quality: 0 } as any);
  assert.ok(id);
  await done(engine);
  assert.equal(engine.jobs[0].status, 'done', engine.jobs[0].error ?? '');
  assert.equal(loads, 1);
  assert.deepEqual(fs.readdirSync(out), ['snap.test.mp4']);
  await engine.close();
});

test('normal jobs are untouched: the page address is passed, no info file', async () => {
  const { engine, ytdlp } = rig(stand({ id: 'n', title: 'N', extractor_key: 'Youtube', formats: [{ url: 'https://cdn.test/a.mp4', ext: 'mp4', vcodec: 'h264', acodec: 'aac', height: 720 }] }));
  const [item] = await engine.inspect('https://snap.test/n');
  assert.equal((item as any).unsafeExt, undefined);
  engine.enqueue([{ media: item, format: 'mp4', quality: 720 }]);
  await done(engine);
  const download = ytdlp()[ytdlp().length - 1].args;
  assert.ok(!download.includes('--load-info-json') && download.includes('https://snap.test/n'));
  assert.equal(ytdlp().filter(r => r.args.includes('--dump-single-json')).length, 1);
  await engine.close();
});

test('nothing is flagged at check time for on-list merge parts, pictures, storyboards or full formats with odd names', () => {
  const yt = { id: 'y', title: 'T', extractor_key: 'Youtube', ext: 'mp4', formats: [
    { format_id: 'sb0', url: 'https://i.ytimg.com/sb/x/storyboard3_L0/default.jpg', ext: 'mhtml', protocol: 'mhtml', vcodec: 'none', acodec: 'none' },
    { format_id: '18', url: 'https://r.test/a', ext: 'mp4', protocol: 'https', vcodec: 'avc1', acodec: 'mp4a', height: 360 },
    { format_id: '251', url: 'https://r.test/b', ext: 'webm', protocol: 'https', vcodec: 'none', acodec: 'opus' },
    { format_id: '140', url: 'https://r.test/c', ext: 'm4a', protocol: 'https', vcodec: 'none', acodec: 'mp4a' }] };
  assert.equal((normalizeMedia(yt, 'https://www.youtube.com/watch?v=y')[0] as any).unsafeExt, undefined);
  const gifv: any = info('mp4');
  gifv.formats.push({ format_id: 'gif', url: 'https://i.test/a.gif', ext: 'gif', protocol: 'https', vcodec: 'none', acodec: 'none' });
  assert.equal((normalizeMedia(gifv, 'https://snap.test/s')[0] as any).unsafeExt, undefined);
  const ogv = info('mp4', { ext: 'ogv' });
  assert.equal((normalizeMedia(ogv, 'https://snap.test/s')[0] as any).unsafeExt, undefined);
  const real = info('mp4', { ext: 'IRZXSOY' });
  assert.equal((normalizeMedia(real, 'https://snap.test/s')[0] as any).unsafeExt, undefined);
});

// ---- an extension of any length is recognised as yt-dlp's refusal
const LONG = 'A'.repeat(250);
const longRefusal = `ERROR: The extracted extension ('${LONG}') is unusual and will be skipped for safety reasons. If you believe this is an error, please report this issue on  https://github.com/yt-dlp/yt-dlp/issues?q= , filling out the appropriate issue template.`;
test('friendlyError names a refused extension of any length as the odd-file sentence', () => {
  assert.equal(friendlyError(longRefusal), ENGINE_TEXT['error-odd-file']);
});
test('a long refused extension takes the safe retry and never asks the updater', async () => {
  let asked = 0, loads = 0;
  const { engine } = rig((c, args) => {
    if (args.includes('--dump-single-json')) return stand(info(LONG))(c, args);
    if (!args.includes('--load-info-json')) return void setTimeout(() => c.finish(1, longRefusal), 0);
    loads++; return stand(info(LONG))(c, args);
  }, { outdated: async () => { asked++; return false; } });
  engine.enqueueDirect({ url: 'https://snap.test/s', format: 'mp4', quality: 0 } as any);
  await done(engine);
  assert.equal(engine.jobs[0].status, 'done', engine.jobs[0].error ?? '');
  assert.equal(loads, 1); assert.equal(asked, 0);
  await engine.close();
});

// ---- merge parts are named by yt-dlp's prepend_extension, which its unusual-extension guard never checks
const dash = (videoExt: string, extra: any = {}) => ({ id: 'd', title: 'Dash', extractor_key: 'Generic', webpage_url: 'https://snap.test/d.mpd', formats: [
  { format_id: 'a', url: 'https://cdn.test/a.m4a', ext: 'm4a', protocol: 'https', vcodec: 'none', acodec: 'mp4a.40.2' },
  { format_id: 'v', url: `https://cdn.test/p.${videoExt}`, ext: videoExt, protocol: 'https', vcodec: 'avc1.64001f', acodec: 'none', height: 720, ...extra }] });
/** Every file name under `dir`, folders included, at any depth. */
const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? [e.name, ...walk(path.join(dir, e.name))] : [e.name]);
const offList = (name: string) => /\.(?:exe|lnk|url|hta)(?:\.part|\.ytdl)*$/i.test(name);

test('a video-only or audio-only plain http format with an off-list extension is flagged at check time; full formats are not', () => {
  assert.equal((normalizeMedia(dash('exe'), 'https://snap.test/d.mpd')[0] as any).unsafeExt, true);
  // A DASH set with no codecs attribute: vcodec unknown, acodec none. Still a merge part.
  assert.equal((normalizeMedia(dash('lnk', { vcodec: undefined }), 'https://snap.test/d.mpd')[0] as any).unsafeExt, true);
  assert.equal((normalizeMedia(dash('mp4'), 'https://snap.test/d.mpd')[0] as any).unsafeExt, undefined);
  // HLS and DASH segment formats are not plain http: never flagged (safeInfo cannot rewrite them).
  assert.equal((normalizeMedia(dash('exe', { protocol: 'm3u8_native' }), 'https://snap.test/d.mpd')[0] as any).unsafeExt, undefined);
});

test('a checked DASH item whose video part has an off-list extension downloads through the safe rewrite, with our own names only', async () => {
  const seen: any = {};
  const { engine, ytdlp, out } = rig(stand(dash('exe'), seen));
  const [item] = await engine.inspect('https://snap.test/d.mpd');
  engine.enqueue([{ media: item, format: 'mp4', quality: 720 }]);
  await done(engine);
  assert.equal(engine.jobs[0].status, 'done', engine.jobs[0].error ?? '');
  assert.ok(ytdlp().filter(r => !r.args.includes('--dump-single-json')).every(r => r.args.includes('--load-info-json')), 'no normal download ran');
  assert.deepEqual(seen.loaded.formats.map((f: any) => f.ext).sort(), ['m4a', 'mp4']);
  assert.ok(!walk(out).some(offList));
  await engine.close();
});

/** A normal yt-dlp download that writes merge parts with the page's extension, then fails or succeeds. */
const writesParts = (code: number) => (c: any, args: string[]) => {
  if (args.includes('--dump-single-json')) return stand(dash('exe'))(c, args);
  const work = path.dirname(after(args, '--output'));
  fs.writeFileSync(path.join(work, 'source.fv.exe'), 'MZ' + 'x'.repeat(1278));
  fs.writeFileSync(path.join(work, 'source.fclip.mp4.exe.part'), 'MZ' + 'x'.repeat(100));
  fs.writeFileSync(path.join(work, 'source.fa.m4a'), 'a'.repeat(900));
  if (code === 0) { const file = path.join(work, 'source.mp4'); fs.writeFileSync(file, 'x'.repeat(2000)); c.line(`FILE:${file}`); }
  setTimeout(() => c.finish(code, code ? 'ERROR: Postprocessing: Error opening input files: Invalid data found when processing input' : ''), 0);
};
for (const code of [1, 0]) {
  test(`a normal download that leaves an off-list file (yt-dlp exit ${code}) has it deleted and fails with the odd-file sentence`, async () => {
    const { engine, out } = rig(writesParts(code));
    // A browser download: never checked, so nothing was flagged before the run.
    engine.enqueueDirect({ url: 'https://snap.test/d.mpd', format: 'mp4', quality: 0 } as any);
    await done(engine);
    assert.equal(engine.jobs[0].status, 'error');
    assert.equal(engine.jobs[0].error, ENGINE_TEXT['error-odd-file']);
    // Parts are written next to the output template, inside the work folder in the download folder: neither holds an off-list file.
    assert.deepEqual(walk(out).filter(offList), []);
    await engine.close();
  });
}

test('a paused fragmented download keeps its .part-FragN, .ytdl and .part files and stays resumable', async () => {
  let job: any;
  const { engine, out } = rig((c, args) => {
    if (args.includes('--dump-single-json')) return stand(info('mp4'))(c, args);
    const work = path.dirname(after(args, '--output'));
    for (const name of ['source.f1.mp4.part-Frag2', 'source.f1.mp4.part-Frag3.part', 'source.f1.mp4.ytdl', 'source.f2.m4a.part']) fs.writeFileSync(path.join(work, name), 'x'.repeat(500));
    c.line('MK:{"downloaded_bytes":500,"total_bytes":5000}');
  });
  engine.enqueueDirect({ url: 'https://snap.test/s', format: 'mp4', quality: 0 } as any);
  await wait(() => fs.existsSync(out) && walk(out).includes('source.f1.mp4.ytdl'));
  job = engine.jobs[0];
  engine.pause(job.jobId);
  await wait(() => job.status === 'paused' && job.resumable !== undefined);
  await new Promise(r => setTimeout(r, 50));
  assert.equal(job.status, 'paused'); assert.equal(job.resumable, true); assert.equal(job.error, undefined);
  for (const name of ['source.f1.mp4.part-Frag2', 'source.f1.mp4.part-Frag3.part', 'source.f1.mp4.ytdl', 'source.f2.m4a.part']) assert.ok(walk(out).includes(name), name);
  await engine.close();
});
