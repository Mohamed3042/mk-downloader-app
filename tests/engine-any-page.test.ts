import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { Engine } from '../electron/engine';

const temp = (name: string) => fs.mkdtempSync(path.join(os.tmpdir(), `mk-${name}-`));
const wait = async (ok: () => boolean, limit = 10000) => { const start = Date.now(); while (!ok()) { if (Date.now() - start > limit) throw new Error('Timed out'); await new Promise(resolve => setTimeout(resolve, 10)); } };
const goodProbe = JSON.stringify({ streams: [{ codec_type: 'video', codec_name: 'h264', pix_fmt: 'yuv420p', width: 320, height: 180 }, { codec_type: 'audio', codec_name: 'aac' }], format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', duration: '10' } });
const fmt = (extra: any = {}) => ({ vcodec: 'h264', acodec: 'aac', height: 720, ext: 'mp4', ...extra });

function child() {
  const c: any = new EventEmitter();
  c.stdout = new PassThrough(); c.stderr = new PassThrough();
  c.finish = (code: number, message = '') => { if (c.done) return; c.done = true; if (message) c.stderr.write(message); c.stdout.end(); c.stderr.end(); setTimeout(() => c.emit('close', code), 2); };
  c.kill = () => c.finish(1);
  c.line = (line: string) => c.stdout.write(`${line}\n`);
  return c;
}
interface Rig { ytdlp?: (c: any, args: string[], n: number) => void; ffprobe?: (c: any, args: string[], n: number) => void; ffmpeg?: (c: any, args: string[]) => void; }
function rig(behaviour: Rig = {}, options: any = {}) {
  const runs: { tool: string; args: string[] }[] = [];
  let ytdlpCount = 0, probeCount = 0, probing = 0, maxProbing = 0;
  const stub: any = (file: string, args: string[]) => {
    const tool = path.basename(file).replace(/\.exe$/, '');
    const c = child();
    runs.push({ tool, args });
    if (tool === 'ffprobe') {
      probing++; maxProbing = Math.max(maxProbing, probing); c.on('close', () => probing--);
      if (behaviour.ffprobe) behaviour.ffprobe(c, args, probeCount++);
      else setTimeout(() => { c.stdout.write(goodProbe); c.finish(0); }, 0);
    } else if (tool === 'ffmpeg') {
      if (behaviour.ffmpeg) behaviour.ffmpeg(c, args);
      else setTimeout(() => { c.line('out_time_us=5000000'); c.line('progress=end'); fs.writeFileSync(args[args.length - 1], 'y'.repeat(500)); c.finish(0); }, 0);
    } else if (tool === 'yt-dlp') behaviour.ytdlp?.(c, args, ytdlpCount++);
    return c;
  };
  const directory = temp('any-page');
  const engine = new Engine({ data: path.join(directory, 'data'), downloads: path.join(directory, 'out'), tools: directory, spawn: stub, ...options });
  return { engine, runs, directory, out: path.join(directory, 'out'), ytdlp: () => runs.filter(r => r.tool === 'yt-dlp'), probes: () => runs.filter(r => r.tool === 'ffprobe'), maxProbing: () => maxProbing };
}
const json = (value: any) => (c: any) => setTimeout(() => { c.stdout.write(JSON.stringify(value)); c.finish(0); }, 0);
const fail = (message: string) => (c: any) => setTimeout(() => c.finish(1, message), 0);
const argAfter = (args: string[], flag: string) => args[args.indexOf(flag) + 1];
const workOf = (args: string[]) => path.dirname(argAfter(args, '--output'));
/** A yt-dlp stand-in that answers reads with `info` and downloads a file named source.<ext>. */
const readAndDownload = (info: any, ext = 'mp4') => (c: any, args: string[]) => {
  if (args.includes('--dump-single-json')) return json(info)(c);
  setTimeout(() => { const file = path.join(workOf(args), `source.${ext}`); fs.writeFileSync(file, 'x'.repeat(2000)); c.line(`FILE:${file}`); c.finish(0); }, 0);
};
const done = async (engine: Engine) => { await wait(() => engine.jobs.length > 0 && ['done', 'error'].includes(engine.jobs[0].status)); };

// ---- Vimeo pasted links
test('a pasted vimeo.com link reads the player page with the vimeo referer and downloads with it', async () => {
  const info = { id: '12345678', title: 'A film', extractor_key: 'Vimeo', formats: [fmt()] };
  const { engine, ytdlp } = rig({ ytdlp: readAndDownload(info) });
  const items = await engine.inspect('https://vimeo.com/12345678');
  const read = ytdlp()[0].args;
  assert.equal(read[read.length - 1], 'https://player.vimeo.com/video/12345678');
  assert.equal(argAfter(read, '--referer'), 'https://vimeo.com/');
  engine.enqueue([{ media: items[0], format: 'mp4', quality: 720 }]);
  await done(engine);
  assert.equal(engine.jobs[0].status, 'done', engine.jobs[0].error ?? '');
  const download = ytdlp()[1].args;
  assert.equal(argAfter(download, '--referer'), 'https://vimeo.com/');
  await engine.close();
});
test('a DRM-only vimeo answer stays refused with the DRM message', async () => {
  const info = { id: '123456789', title: 'DRM', formats: [{ vcodec: 'h264', acodec: 'aac', has_drm: true }] };
  const { engine } = rig({ ytdlp: json(info) });
  await assert.rejects(engine.inspect('https://vimeo.com/123456789'), (e: any) => e.code === 'protected' && /DRM/.test(e.message));
  await engine.close();
});

// ---- arguments
test('a plain read and download neither chunk the transfer nor ask the generic extractor to impersonate', async () => {
  const info = { id: 'a', title: 'A', formats: [fmt()] };
  const { engine, ytdlp } = rig({ ytdlp: readAndDownload(info) });
  const [item] = await engine.inspect('https://site.test/v');
  assert.ok(!ytdlp()[0].args.includes('--extractor-args') && !ytdlp()[0].args.includes('generic:impersonate') && !ytdlp()[0].args.includes('--impersonate'));
  engine.enqueue([{ media: item, format: 'mp4', quality: 720 }]);
  await done(engine);
  assert.ok(!ytdlp()[1].args.includes('--http-chunk-size'));
  await engine.close();
});
test('a read refused with 403 is retried once with impersonation and the job downloads with it too', async () => {
  const info = { id: 'a', title: 'A', formats: [fmt()] };
  const { engine, ytdlp } = rig({ ytdlp: (c, args, n) => {
    if (args.includes('--dump-single-json') && !args.includes('--impersonate')) return fail('ERROR: [generic] Unable to download webpage: HTTP Error 403: Forbidden')(c);
    return readAndDownload(info)(c, args);
  } });
  const [item] = await engine.inspect('https://news.test/story');
  assert.equal(ytdlp().length, 2);
  assert.equal(argAfter(ytdlp()[1].args, '--impersonate'), 'chrome');
  engine.enqueue([{ media: item, format: 'mp4', quality: 720 }]);
  await done(engine);
  assert.equal(engine.jobs[0].status, 'done', engine.jobs[0].error ?? '');
  assert.equal(engine.jobs[0].impersonate, true);
  assert.equal(argAfter(ytdlp()[2].args, '--impersonate'), 'chrome');
  await engine.close();
});
test('a site that names a robot check has answered: nothing is asked a second time, by a check or a download', async () => {
  const check = 'ERROR: [generic] Got HTTP Error 403 caused by Cloudflare anti-bot challenge; try again with --extractor-args "generic:impersonate"';
  const one = rig({ ytdlp: fail(check) });
  await assert.rejects(one.engine.inspect('https://news.test/story'), (e: any) => /blocked this request/.test(e.message));
  assert.equal(one.ytdlp().length, 1);
  await one.engine.close();
  const { engine, ytdlp } = rig({ ytdlp: (c, args) => args.includes('--dump-single-json') ? json({ id: 'a', title: 'A', formats: [fmt()] })(c) : fail(check)(c) });
  const [item] = await engine.inspect('https://video.test/v');
  engine.enqueue([{ media: item, format: 'mp4', quality: 720 }]);
  await done(engine);
  assert.equal(engine.jobs[0].status, 'error');
  assert.equal(ytdlp().filter(r => !r.args.includes('--dump-single-json')).length, 1);
  await engine.close();
});
test('a 403 that persists after the retry is said honestly, not as "try again later"', async () => {
  const { engine, ytdlp } = rig({ ytdlp: fail('ERROR: [generic] x: Unable to download webpage: HTTP Error 401: HTTP Forbidden') });
  await assert.rejects(engine.inspect('https://reuters.test/video'), (e: any) => /refused the download/.test(e.message) && !/try again later/i.test(e.message));
  assert.equal(ytdlp().length, 2);
  await engine.close();
});
test('a 404 is never retried with impersonation and says the page was not found', async () => {
  const { engine, ytdlp } = rig({ ytdlp: fail('ERROR: Unable to download webpage: HTTP Error 404: Not Found') });
  await assert.rejects(engine.inspect('https://site.test/gone'), /This page was not found\. Check the link\./);
  assert.equal(ytdlp().length, 1);
  await engine.close();
});

// ---- probing
test('an audio link with vcodec none and no acodec is probed, not shown as DRM', async () => {
  const info = { id: 'm4a', title: 'Sound', extractor_key: 'Generic', formats: [{ url: 'https://cdn.test/a.m4a', vcodec: 'none', ext: 'm4a' }] };
  const audioProbe = JSON.stringify({ streams: [{ codec_type: 'audio', codec_name: 'aac', sample_rate: '44100' }], format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', duration: '3.0' } });
  const { engine, probes } = rig({ ytdlp: json(info), ffprobe: c => setTimeout(() => { c.stdout.write(audioProbe); c.finish(0); }, 0) });
  const [item] = await engine.inspect('https://cdn.test/a.m4a');
  assert.equal(probes().length, 1);
  assert.equal(item.hasAudio, true); assert.equal(item.hasVideo, false); assert.equal(item.duration, 3);
  await engine.close();
});
test('real video whose container states no duration but a size is read as media of unknown length', async () => {
  const info = { id: 'x', title: 'x', extractor_key: 'Generic', formats: [{ url: 'https://cdn.test/x', ext: 'unknown_video' }] };
  const { engine } = rig({ ytdlp: json(info), ffprobe: c => setTimeout(() => { c.stdout.write(JSON.stringify({ streams: [{ codec_type: 'video', codec_name: 'h264', width: 320, height: 180 }], format: { format_name: 'mov,mp4', size: '52000' } })); c.finish(0); }, 0) });
  const [item] = await engine.inspect('https://cdn.test/x');
  assert.equal(item.hasVideo, true); assert.equal(item.duration, undefined);
  await engine.close();
});
test('a picture or a file ffprobe cannot read is a coded not-media error with no raw text', async () => {
  const info = { id: 'x', title: 'x', extractor_key: 'Generic', formats: [{ url: 'https://cdn.test/x', ext: 'unknown_video' }] };
  const cases: [string, (c: any) => void][] = [
    ['image', c => setTimeout(() => { c.stdout.write(JSON.stringify({ streams: [{ codec_type: 'video', codec_name: 'png' }], format: { format_name: 'png_pipe' } })); c.finish(0); }, 0)],
    ['unreadable', c => setTimeout(() => c.finish(1, '[mp3 @ 000] Failed to read frame size: Could not seek\nhttps://x.test/f.pdf: Invalid argument'), 0)],
  ];
  for (const [name, ffprobe] of cases) {
    const { engine } = rig({ ytdlp: json(info), ffprobe });
    await assert.rejects(engine.inspect('https://cdn.test/x'), (e: any) => e.code === 'not-media' && e.message === 'This link is a picture or a file, not a video or audio.' && !/ffprobe|Invalid|frame/.test(e.message), name);
    await engine.close();
  }
});
test('a link the media server refuses is not called a picture', async () => {
  const info = { id: 'x', title: 'x', extractor_key: 'Generic', formats: [{ url: 'https://cdn.test/x', ext: 'mp4' }] };
  const { engine } = rig({ ytdlp: json(info), ffprobe: c => setTimeout(() => c.finish(1, 'Server returned 403 Forbidden (access denied)'), 0) });
  await assert.rejects(engine.inspect('https://cdn.test/x'), (e: any) => e.code !== 'not-media');
  await engine.close();
});

// ---- pages with several videos, probe order and cost
test('a playlist is decided before anything is probed', async () => {
  const entries = [1, 2, 3].map(i => ({ id: `v${i}`, title: `V${i}`, formats: [{ url: `https://cdn.test/${i}.mp4`, vcodec: 'none' }] }));
  const { engine, probes } = rig({ ytdlp: json({ _type: 'playlist', extractor_key: 'YoutubeTab', entries }) });
  await assert.rejects(engine.inspect('https://www.youtube.com/playlist?list=PL1'), /This is a playlist\. Paste the link of one video\./);
  assert.equal(probes().length, 0);
  await engine.close();
});
test('a page with many unprobed videos probes at most 6, three at a time, and leaves the rest unknown', async () => {
  const entries = Array.from({ length: 10 }, (_, i) => ({ id: `v${i}`, title: `V${i}`, webpage_url: 'https://page.test/p', formats: [{ url: `https://cdn.test/${i}.mp4`, ext: 'mp4' }] }));
  const { engine, probes, maxProbing } = rig({ ytdlp: json({ _type: 'playlist', extractor_key: 'Generic', webpage_url: 'https://page.test/p', entries }), ffprobe: c => setTimeout(() => { c.stdout.write(goodProbe); c.finish(0); }, 20) });
  const items = await engine.inspect('https://page.test/p');
  assert.equal(items.length, 10);
  assert.equal(probes().length, 6);
  assert.ok(maxProbing() <= 3 && maxProbing() >= 2, String(maxProbing()));
  assert.equal(items[9].hasVideo, true); // unknown, offered
  assert.deepEqual(items.map(i => i.playlistIndex), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  await engine.close();
});
test('on a page, an entry that is not media is dropped, and only when none is left is the link refused', async () => {
  const entries = [{ id: 'a', title: 'A', webpage_url: 'https://page.test/p', formats: [{ url: 'https://cdn.test/a.png', vcodec: 'none' }] }, { id: 'b', title: 'B', webpage_url: 'https://page.test/p', formats: [{ url: 'https://cdn.test/b.mp4', vcodec: 'none' }] }];
  const { engine } = rig({ ytdlp: json({ _type: 'playlist', extractor_key: 'Generic', webpage_url: 'https://page.test/p', entries }), ffprobe: (c, args) => setTimeout(() => { if (args[args.length - 1].endsWith('a.png')) c.stdout.write(JSON.stringify({ streams: [{ codec_type: 'video' }], format: { format_name: 'png_pipe' } })); else c.stdout.write(goodProbe); c.finish(0); }, 0) });
  const items = await engine.inspect('https://page.test/p');
  assert.deepEqual(items.map(i => i.id), ['b']);
  await engine.close();
});

// ---- odd extensions
test('an odd extension tries the normal download, then the safe path once; when yt-dlp still refuses the guard stays on and it is not retried again', async () => {
  const info = { id: 's', title: 'Spotlight', extractor_key: 'Generic', formats: [{ url: 'https://cdn.test/s', vcodec: 'h264', acodec: 'aac', ext: 'IRZXSOY', height: 720 }] };
  let runs = 0;
  const { engine, ytdlp, out } = rig({ ytdlp: (c, args) => { if (args.includes('--dump-single-json')) return json(info)(c); runs++; setTimeout(() => c.finish(1, "ERROR: The extracted extension ('../../Desktop/x') is unusual and will be skipped for safety reasons."), 0); } });
  const [item] = await engine.inspect('https://snap.test/s');
  assert.equal((item as any).unsafeExt, undefined);
  engine.enqueue([{ media: item, format: 'mp4', quality: 720 }]);
  await done(engine);
  assert.equal(engine.jobs[0].status, 'error');
  assert.match(engine.jobs[0].error!, /unusual type/);
  // The normal download, then one through the rewritten info file.
  assert.equal(runs, 2);
  assert.equal(ytdlp().filter(r => r.args.includes('--load-info-json')).length, 1);
  assert.ok(ytdlp().every(r => !r.args.includes('--compat-options')));
  assert.deepEqual(fs.readdirSync(out), []);
  await engine.close();
});
test('a source file with an odd name outside source.<token> in the work folder is refused', async () => {
  const { engine, out } = rig({ ytdlp: (c, args) => setTimeout(() => { const file = path.join(workOf(args), 'evil name.exe'); fs.writeFileSync(file, 'x'.repeat(2000)); c.line(`FILE:${file}`); c.finish(0); }, 0) });
  engine.enqueueDirect({ url: 'https://site.test/v', format: 'mp4', quality: 720, title: 'T' });
  await done(engine);
  assert.equal(engine.jobs[0].status, 'error');
  assert.ok(!fs.readdirSync(out).some(n => n.endsWith('.exe')));
  await engine.close();
});

test('a download refused with 403 is run again impersonating and in 10 MB pieces, once', async () => {
  const info = { id: 'a', title: 'A', formats: [fmt()] };
  const { engine, ytdlp } = rig({ ytdlp: (c, args) => {
    if (args.includes('--dump-single-json')) return json(info)(c);
    if (!args.includes('--http-chunk-size')) return fail('ERROR: unable to download video data: HTTP Error 403: Forbidden')(c);
    return readAndDownload(info)(c, args);
  } });
  const [item] = await engine.inspect('https://video.test/v');
  engine.enqueue([{ media: item, format: 'mp4', quality: 720 }]);
  await done(engine);
  assert.equal(engine.jobs[0].status, 'done', engine.jobs[0].error ?? '');
  const downloads = ytdlp().filter(r => !r.args.includes('--dump-single-json'));
  assert.ok(!downloads[0].args.includes('--http-chunk-size'));
  assert.equal(argAfter(downloads[1].args, '--http-chunk-size'), '10M');
  await engine.close();
});
test('a 403 on a job that was already impersonating still gets the chunked retry, then stops', async () => {
  const info = { id: 'a', title: 'A', formats: [fmt()] };
  const { engine, ytdlp } = rig({ ytdlp: (c, args) => {
    if (args.includes('--dump-single-json') && !args.includes('--impersonate')) return fail('ERROR: [generic] Unable to download webpage: HTTP Error 403: Forbidden')(c);
    if (args.includes('--dump-single-json')) return json(info)(c);
    return fail('ERROR: unable to download video data: HTTP Error 403: Forbidden')(c);
  } });
  const [item] = await engine.inspect('https://video.test/v');
  engine.enqueue([{ media: item, format: 'mp4', quality: 720 }]);
  await done(engine);
  assert.equal(engine.jobs[0].status, 'error');
  assert.equal(ytdlp().filter(r => !r.args.includes('--dump-single-json')).length, 2);
  await engine.close();
});
test('a 429 read is never retried with impersonation', async () => {
  const { engine, ytdlp } = rig({ ytdlp: fail('ERROR: [generic] x: Unable to download webpage: HTTP Error 429: Too Many Requests') });
  await assert.rejects(engine.inspect('https://upload.wikimedia.test/a.webm'), (e: any) => /limiting requests/.test(e.message));
  assert.equal(ytdlp().length, 1);
  assert.ok(!ytdlp()[0].args.includes('--impersonate'));
  await engine.close();
});
test('an animated picture is offered as a video; a still one is refused', async () => {
  const animated = JSON.stringify({ streams: [{ codec_type: 'video', codec_name: 'gif', width: 400, height: 400, nb_frames: '30' }], format: { format_name: 'gif', duration: '3.0' } });
  const still = JSON.stringify({ streams: [{ codec_type: 'video', codec_name: 'png', width: 400, height: 400 }], format: { format_name: 'png_pipe' } });
  const entry = (name: string) => ({ id: name, title: name, ext: name.split('.').pop(), url: 'https://cdn.test/' + name, formats: [{ url: 'https://cdn.test/' + name, ext: name.split('.').pop() }] });
  const one = rig({ ytdlp: json(entry('a.gif')), ffprobe: (c) => { setTimeout(() => { c.stdout.write(animated); c.finish(0); }, 0); } });
  const [item] = await one.engine.inspect('https://cdn.test/a.gif');
  assert.equal(item.hasVideo, true); assert.equal(item.hasAudio, false);
  await one.engine.close();
  const two = rig({ ytdlp: json(entry('b.png')), ffprobe: (c) => { setTimeout(() => { c.stdout.write(still); c.finish(0); }, 0); } });
  await assert.rejects(two.engine.inspect('https://cdn.test/b.png'), (e: any) => e.code === 'not-media');
  await two.engine.close();
});
test('an animated WebP with no frame count is read again with its frames counted', async () => {
  const first = JSON.stringify({ streams: [{ codec_type: 'video', codec_name: 'webp', width: 200, height: 200 }], format: { format_name: 'webp_pipe' } });
  const counted = JSON.stringify({ streams: [{ codec_type: 'video', codec_name: 'webp', width: 200, height: 200, nb_read_frames: '24' }], format: { format_name: 'webp_pipe' } });
  const e = { id: 'w', title: 'w', url: 'https://cdn.test/w.webp', formats: [{ url: 'https://cdn.test/w.webp', ext: 'webp' }] };
  const { engine, probes } = rig({ ytdlp: json(e), ffprobe: (c, args) => { setTimeout(() => { c.stdout.write(args.includes('-count_frames') ? counted : first); c.finish(0); }, 0); } });
  const [item] = await engine.inspect('https://cdn.test/w.webp');
  assert.equal(item.hasVideo, true);
  assert.equal(probes().length, 2);
  assert.ok(probes()[1].args.includes('-count_frames'));
  await engine.close();
});
test('a DRM service the engine cannot read is answered as DRM, and one it can read is not', async () => {
  const unreadable = rig({ ytdlp: fail('ERROR: Unsupported URL: https://play.anghami.com/song/1234567') });
  await assert.rejects(unreadable.engine.inspect('https://play.anghami.com/song/1234567'), (e: any) => e.code === 'protected' && /DRM/.test(e.message) && /Unsupported URL/.test(e.detail));
  await unreadable.engine.close();
  const page = rig({ ytdlp: fail('ERROR: Unsupported URL: https://shahid.mbc.net/en/home') });
  await assert.rejects(page.engine.inspectPage({ pageUrl: 'https://shahid.mbc.net/en/home' }), (e: any) => e.code === 'protected');
  await page.engine.close();
  const readable = rig({ ytdlp: json({ id: 'ep', title: 'Episode', formats: [fmt()] }) });
  const [item] = await readable.engine.inspect('https://open.spotify.com/episode/abc');
  assert.equal(item.title, 'Episode');
  const readableApple = rig({ ytdlp: json({ id: 'p', title: 'Podcast', formats: [fmt()] }) });
  assert.equal((await readableApple.engine.inspect('https://music.apple.com/us/podcast/x')).length, 1);
  await readable.engine.close(); await readableApple.engine.close();
});
test('a stream the page offered that is gone never says "check the link"', async () => {
  const { engine } = rig({ ytdlp: (c, args) => args[args.length - 1] === 'https://page.test/p' ? fail('ERROR: Unsupported URL: x')(c) : fail('ERROR: unable to download video data: HTTP Error 404: Not Found')(c) });
  await assert.rejects(engine.inspectPage({ pageUrl: 'https://page.test/p', streams: [{ url: 'https://cdn.test/gone.m3u8' }] }), (e: any) => !/not found|Check the link/i.test(e.message) && /download failed/.test(e.message) && /404/.test(e.detail));
  await engine.close();
});
test('a job from a page stream that is gone fails with a plain sentence, a typed link still says not found', async () => {
  const info = pageInfo('s1');
  const gone = rig({ ytdlp: (c, args) => args.includes('--dump-single-json') ? (args[args.length - 1] === 'https://page.test/p' ? fail('ERROR: Unsupported URL: x')(c) : json(info)(c)) : fail('ERROR: unable to download video data: HTTP Error 404: Not Found')(c) });
  const items = await gone.engine.inspectPage({ pageUrl: 'https://page.test/p', streams: [{ url: 'https://cdn.test/s1.m3u8' }] });
  gone.engine.enqueue([{ media: items[0], format: 'mp4', quality: 720 }]);
  await done(gone.engine);
  assert.equal(gone.engine.jobs[0].status, 'error');
  assert.ok(!/not found/i.test(gone.engine.jobs[0].error ?? ''), gone.engine.jobs[0].error ?? '');
  assert.match(gone.engine.jobs[0].detail ?? '', /404/);
  await gone.engine.close();
  const typed = rig({ ytdlp: (c, args) => args.includes('--dump-single-json') ? json({ id: 'a', title: 'A', formats: [fmt()] })(c) : fail('ERROR: unable to download video data: HTTP Error 404: Not Found')(c) });
  const [item] = await typed.engine.inspect('https://video.test/v');
  typed.engine.enqueue([{ media: item, format: 'mp4', quality: 720 }]);
  await done(typed.engine);
  assert.match(typed.engine.jobs[0].error ?? '', /not found/i);
  await typed.engine.close();
});

// ---- the page reader
const pageInfo = (id: string, extra: any = {}) => ({ id, title: `Video ${id}`, formats: [fmt({ url: `https://cdn.test/${id}.mp4` })], ...extra });
test('inspectPage registers its items so enqueue accepts them and the job keeps the request context', async () => {
  const { engine, ytdlp } = rig({ ytdlp: (c, args) => args.includes('--dump-single-json') ? (args[args.length - 1] === 'https://page.test/p' ? fail('ERROR: Unsupported URL: https://page.test/p')(c) : json(pageInfo('s1'))(c)) : readAndDownload(pageInfo('s1'))(c, args) });
  const items = await engine.inspectPage({ pageUrl: 'https://page.test/p', userAgent: 'UA/9', streams: [{ url: 'https://cdn.test/s1.m3u8', referer: 'https://player.test/' }] });
  assert.equal(items.length, 1);
  engine.enqueue([{ media: items[0], format: 'mp4', quality: 720 }]);
  await done(engine);
  assert.equal(engine.jobs[0].status, 'done', engine.jobs[0].error ?? '');
  const download = ytdlp().at(-1)!.args;
  assert.equal(argAfter(download, '--referer'), 'https://player.test/');
  assert.equal(argAfter(download, '--user-agent'), 'UA/9');
  assert.ok(!download.includes('--cookies'));
  await engine.close();
});
test('inspectPage keeps cookies for the job only when the request carried them', async () => {
  const { engine } = rig({ ytdlp: (c, args) => args.includes('--dump-single-json') ? json(pageInfo('s1'))(c) : readAndDownload(pageInfo('s1'))(c, args) });
  const cookies = '# Netscape HTTP Cookie File\n.page.test\tTRUE\t/\tFALSE\t0\tsid\tabc\n';
  const withCookies = await engine.inspectPage({ pageUrl: 'https://page.test/p', cookies });
  engine.enqueue([{ media: withCookies[0], format: 'mp4', quality: 720 }]);
  assert.equal(engine.jobs[0].hadCookies, true);
  await engine.close();
});
test('streams of kind page are read with their named extractor and the page\'s server as referer', async () => {
  const seen: string[][] = [];
  const { engine } = rig({ ytdlp: (c, args) => { seen.push(args); return args[args.length - 1] === 'https://page.test/p' ? fail('ERROR: Unsupported URL: x')(c) : json(pageInfo('yt1', { extractor_key: 'Youtube' }))(c); } });
  const items = await engine.inspectPage({ pageUrl: 'https://page.test/p', streams: [{ url: 'https://www.youtube.com/embed/abc', kind: 'page' }] });
  assert.equal(items.length, 1);
  const embed = seen.find(a => a[a.length - 1].includes('youtube.com/embed'))!;
  assert.equal(argAfter(embed, '--ies'), 'default,-generic');
  assert.equal(argAfter(embed, '--referer'), 'https://page.test/', 'no more than its server, as a browser does it');
  await engine.close();
});
test('all: true returns media from up to 5 successful streams, deduped, two reads at a time; default is the first success', async () => {
  let active = 0, peak = 0;
  const answer = (c: any, args: string[]) => {
    const target = args[args.length - 1];
    if (target === 'https://page.test/p') return fail('ERROR: Unsupported URL: x')(c);
    active++; peak = Math.max(peak, active); c.on('close', () => active--);
    const id = target.includes('dup') ? 'same' : target.replace(/\D/g, '') || 'z';
    setTimeout(() => { c.stdout.write(JSON.stringify(pageInfo(id, { formats: [fmt({ url: `https://cdn.test/${id}.mp4` })] }))); c.finish(0); }, 15);
  };
  const streams = [1, 2, 3, 4, 5, 6, 7].map(i => ({ url: `https://cdn.test/s${i}.m3u8` })).concat([{ url: 'https://cdn.test/dup.m3u8' }]);
  const a = rig({ ytdlp: answer });
  const first = await a.engine.inspectPage({ pageUrl: 'https://page.test/p', streams });
  assert.equal(first.length, 1);
  await a.engine.close();
  const b = rig({ ytdlp: answer });
  const all = await b.engine.inspectPage({ pageUrl: 'https://page.test/p', streams, all: true });
  assert.ok(all.length >= 2 && all.length <= 5, String(all.length));
  assert.equal(new Set(all.map(i => `${i.url}|${i.id}`)).size, all.length);
  assert.ok(peak <= 2, String(peak));
  b.engine.enqueue([{ media: all[0], format: 'mp4', quality: 720 }]);
  await b.engine.close();
});

// ---- messages carried by the engine
test('an engine with an updater never promises an update it does not have', async () => {
  const { engine } = rig({ ytdlp: fail('ERROR: [site] 1: Unable to extract video data; please report this issue') }, { outdated: async () => false });
  await assert.rejects(engine.inspect('https://site.test/v'), (e: any) => /cannot be read right now/.test(e.message) && !/needs an update/.test(e.message));
  await engine.close();
});
test('a page link that is not supported says to open the page, press play and use the blue button', async () => {
  const { engine } = rig({ ytdlp: fail('ERROR: Unsupported URL: https://site.test/x') });
  await assert.rejects(engine.inspect('https://site.test/x'), (e: any) => e.code === 'unsupported' && /press play, then use the blue button/.test(e.message));
  await engine.close();
});

// ---- placing the file does not block
test('a finished file is placed without the synchronous file calls', async () => {
  const links = fs.linkSync, renames = fs.renameSync, copies = fs.copyFileSync;
  const { engine, out } = rig({ ytdlp: readAndDownload({ id: 'a', title: 'A', formats: [fmt()] }) });
  const [item] = await engine.inspect('https://site.test/a');
  let sync = 0;
  (fs as any).linkSync = (...a: any[]) => { if (a.some(x => String(x).includes('complete.'))) sync++; return (links as any)(...a); };
  (fs as any).renameSync = (...a: any[]) => { if (a.some(x => String(x).includes('complete.'))) sync++; return (renames as any)(...a); };
  (fs as any).copyFileSync = (...a: any[]) => { if (a.some(x => String(x).includes('complete.'))) sync++; return (copies as any)(...a); };
  try {
    engine.enqueue([{ media: item, format: 'mp4', quality: 720 }]);
    await done(engine);
  } finally { (fs as any).linkSync = links; (fs as any).renameSync = renames; (fs as any).copyFileSync = copies; }
  assert.equal(engine.jobs[0].status, 'done', engine.jobs[0].error ?? '');
  assert.equal(sync, 0);
  assert.ok(fs.existsSync(engine.jobs[0].file!));
  assert.equal(path.dirname(engine.jobs[0].file!), out);
  await engine.close();
});

// ---- probe the best format, retry a refused download with impersonation, 401 is a refusal
test('the probe reads the best format, not a picture that comes first (imgur gifv)', async () => {
  const info = { id: 'g', title: 'G', extractor_key: 'Imgur', formats: [{ url: 'https://i.imgur.com/g.gif', ext: 'gif', acodec: 'none' }, { url: 'https://i.imgur.com/g.mp4', ext: 'mp4' }] };
  const { engine, probes } = rig({ ytdlp: json(info) });
  const [item] = await engine.inspect('https://i.imgur.com/g.gifv');
  assert.equal(probes()[0].args.at(-1), 'https://i.imgur.com/g.mp4');
  assert.equal(item.hasVideo, true);
  await engine.close();
});
test('a download refused with 403 is run once more the way a browser asks', async () => {
  const info = { id: 'a', title: 'A', formats: [fmt()] };
  const { engine, ytdlp } = rig({ ytdlp: (c, args) => {
    if (args.includes('--dump-single-json')) return json(info)(c);
    if (!args.includes('--impersonate')) return fail('ERROR: unable to download video data: HTTP Error 403: Forbidden')(c);
    return readAndDownload(info)(c, args);
  } });
  const [item] = await engine.inspect('https://news.test/v');
  engine.enqueue([{ media: item, format: 'mp4', quality: 720 }]);
  await done(engine);
  assert.equal(engine.jobs[0].status, 'done', engine.jobs[0].error ?? '');
  assert.equal(engine.jobs[0].impersonate, true);
  await engine.close();
});
test('a download that is still refused after the retry says so and does not retry forever', async () => {
  const info = { id: 'a', title: 'A', formats: [fmt()] };
  const { engine, ytdlp } = rig({ ytdlp: (c, args) => args.includes('--dump-single-json') ? json(info)(c) : fail('ERROR: unable to download video data: HTTP Error 403: Forbidden')(c) });
  const [item] = await engine.inspect('https://news.test/v');
  engine.enqueue([{ media: item, format: 'mp4', quality: 720 }]);
  await done(engine);
  assert.equal(engine.jobs[0].status, 'error');
  assert.match(engine.jobs[0].error!, /refused the download/);
  assert.equal(ytdlp().filter(r => !r.args.includes('--dump-single-json')).length, 2);
  await engine.close();
});
test('a probe the media server answers with 401, 4XX or 5XX shows a plain sentence, never ffprobe text', async () => {
  const info = { id: 'x', title: 'x', extractor_key: 'Generic', formats: [{ url: 'https://cdn.test/x', ext: 'mp4' }] };
  for (const raw of ['Server returned 401 Unauthorized (authorization failed)', 'Server returned 5XX Server Error reply', 'Server returned 4XX Client Error, but not one of 40{0,1,3,4}']) {
    const { engine } = rig({ ytdlp: json(info), ffprobe: c => setTimeout(() => c.finish(1, raw), 0) });
    await assert.rejects(engine.inspect('https://cdn.test/x'), (e: any) => e.code !== 'not-media' && !/Server returned|ffprobe|4XX|5XX/.test(e.message), raw);
    await engine.close();
  }
});
