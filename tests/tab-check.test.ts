import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { Engine } from '../electron/engine';

/* The extension's check of a tab, with stand-ins for yt-dlp, ffprobe and ffmpeg. Films of real bytes are in the bench (bench/run.mjs). */
const PAGE = 'https://page.test/watch';
const argAfter = (args: string[], flag: string) => args[args.indexOf(flag) + 1];
const wait = async (ok: () => boolean) => { const start = Date.now(); while (!ok()) { if (Date.now() - start > 8000) throw new Error('Timed out'); await new Promise(resolve => setTimeout(resolve, 5)); } };
const video = (extra: any = {}) => ({ codec_type: 'video', codec_name: 'h264', pix_fmt: 'yuv420p', width: 1280, height: 720, ...extra });
const audio = (extra: any = {}) => ({ codec_type: 'audio', codec_name: 'aac', ...extra });
const probe = (streams: any[], duration = 100) => ({ streams, format: { format_name: 'mov,mp4', duration: String(duration) } });
interface Call { tool: string; args: string[]; target: string; /** The info file as it was when the tool started. */ info?: any; cookies?: string; }
type Answer = { out?: any; fail?: string; /** How the tool ends; 1 when it fails. */ code?: number; lines?: string[]; files?: string[] };

function rig(answer: (call: Call, count: number) => Answer) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mk-tab-'));
  const calls: Call[] = [];
  const spawn: any = (file: string, args: string[]) => {
    const child: any = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.kill = () => {};
    const read = (flag: string) => args.includes(flag) ? fs.readFileSync(argAfter(args, flag), 'utf8') : undefined;
    const info = read('--load-info-json');
    const call: Call = { tool: path.basename(file).replace(/\.exe$/, ''), args, target: read('--batch-file')?.trim() ?? args[args.length - 1], info: info && JSON.parse(info), cookies: read('--cookies') };
    calls.push(call);
    const { out, fail, code = fail ? 1 : 0, lines = [], files = [] } = answer(call, calls.length);
    for (const name of files) fs.writeFileSync(name, 'x'.repeat(4000));
    setTimeout(() => {
      for (const line of lines) child.stdout.write(`${line}\n`);
      if (out !== undefined) child.stdout.write(typeof out === 'string' ? out : JSON.stringify(out));
      if (fail) child.stderr.write(fail);
      child.stdout.end(); child.stderr.end(); setTimeout(() => child.emit('close', code), 2);
    }, 0);
    return child;
  };
  const engine = new Engine({ tools: directory, data: path.join(directory, 'data'), downloads: path.join(directory, 'out'), spawn, retryDelayMs: 5 });
  return { engine, calls, out: path.join(directory, 'out'), ytdlp: () => calls.filter(call => call.tool === 'yt-dlp') };
}
const UNKNOWN = { fail: 'ERROR: No suitable extractor found for URL https://page.test/watch' };
const GONE = { fail: 'ERROR: [generic] Unable to download webpage: HTTP Error 404: Not Found' };
const REFUSED = { fail: 'ERROR: [generic] Unable to download webpage: HTTP Error 403: Forbidden' };
/** The address of the relay that carries the page's session. */
const OURS = /^http:\/\/127\.0\.0\.1:\d+\/[\w-]{36}\/f0\/f\.mp4$/;
const isPage = (call: Call) => call.tool === 'yt-dlp' && call.target === PAGE;
const read = (url: string, extra: any = {}) => ({ out: { id: 'x', title: 'x', extractor_key: 'Generic', duration: 100, formats: [{ url, format_id: '1', protocol: 'https', height: 720, vcodec: 'h264', acodec: 'aac' }], ...extra } });
const LIST = '#EXTM3U\n#EXT-X-TARGETDURATION:50\n#EXTINF:50,\na.ts\n#EXTINF:50,\nb.ts\n#EXT-X-ENDLIST\n';
const ask = (streams: any[], extra: any = {}) => ({ pageUrl: PAGE, pageTitle: 'My film', all: true, players: [{ src: '', duration: 100, live: false }], streams, ...extra });
/** A download that saves the wanted file, a convert that writes its target. */
const save = (call: Call, names = ['source.mp4']): Answer => {
  if (call.tool === 'ffmpeg') return { lines: ['out_time_us=1', 'progress=end'], files: [call.target] };
  const work = path.dirname(argAfter(call.args, '--output'));
  const files = names.map(name => path.join(work, name));
  return { files, lines: files.map(file => `FILE:${file}`) };
};
const finish = async (engine: Engine) => { await wait(() => ['done', 'error'].includes(engine.jobs[0]?.status)); return engine.jobs[0]; };

test('a list whose address no longer answers is read, and saved, from the words the page got', async () => {
  const { engine, ytdlp } = rig(call => {
    if (isPage(call)) return UNKNOWN;
    if (call.tool === 'ffprobe') return { out: probe([video(), audio()]) };
    if (call.args.includes('--dump-single-json')) return call.info ? read(call.info.url, { formats: [{ url: call.info.url, format_id: '0', protocol: 'm3u8_native' }] }) : GONE;
    return save(call);
  });
  const [item] = await engine.inspectPage(ask([{ url: 'https://cdn.test/once/abc', kind: 'hls', text: LIST, referer: PAGE }]));
  assert.deepEqual([item.title, item.duration, item.heights, item.hasAudio], ['My film', 100, [720], true]);
  assert.ok(item.ref);
  engine.enqueueDirect({ url: item.url, title: item.title, format: 'mp4', quality: 720, ref: item.ref });
  assert.equal((await finish(engine)).status, 'done', engine.jobs[0].error ?? '');
  const { info, args } = ytdlp().at(-1)!;
  assert.match(info.formats[0].hls_media_playlist_data, /https:\/\/cdn\.test\/once\/a\.ts/);
  assert.equal(args.includes('https://cdn.test/once/abc'), false, 'the used-up address is not asked again');
  await engine.close();
});
test('an address that was good for the player only is saved from what the check read, after one refusal', async () => {
  let downloads = 0;
  const { engine, ytdlp } = rig(call => {
    if (isPage(call)) return UNKNOWN;
    if (call.tool === 'ffprobe') return { out: probe([video(), audio()]) };
    if (call.args.includes('--dump-single-json')) return read('https://cdn.test/v/720.m3u8', { formats: [{ url: 'https://cdn.test/v/720.m3u8', format_id: '0', protocol: 'm3u8_native', height: 720, vcodec: 'h264', acodec: 'aac' }] });
    return call.tool === 'yt-dlp' && ++downloads === 1 ? REFUSED : save(call);
  });
  const [item] = await engine.inspectPage(ask([{ url: 'https://cdn.test/v/master.m3u8', kind: 'hls' }]));
  engine.enqueueDirect({ url: item.url, format: 'mp4', quality: 720, ref: item.ref });
  assert.equal((await finish(engine)).status, 'done');
  assert.deepEqual(ytdlp().slice(-2).map(call => Boolean(call.info)), [false, true]);
  await engine.close();
});
test('a picture and a sound under two addresses are one film with sound', async () => {
  const { engine, ytdlp } = rig(call => {
    if (isPage(call)) return UNKNOWN;
    if (call.tool === 'ffprobe') return { out: probe([video(), audio()]) };
    if (call.args.includes('--dump-single-json')) return call.target.endsWith('/v') ? read(call.target, { formats: [{ url: call.target, format_id: '0', protocol: 'https', height: 720, vcodec: 'h264', acodec: 'none' }] }) : read(call.target, { formats: [{ url: call.target, format_id: '0', protocol: 'https', vcodec: 'none', acodec: 'aac' }], duration: 100.4 });
    return save(call);
  });
  const items = await engine.inspectPage(ask([{ url: 'https://cdn.test/v', kind: 'file' }, { url: 'https://cdn.test/a', kind: 'file' }]));
  assert.equal(items.length, 1);
  assert.deepEqual([items[0].hasVideo, items[0].hasAudio, items[0].heights], [true, true, [720]]);
  engine.enqueueDirect({ url: items[0].url, format: 'mp4', quality: 720, ref: items[0].ref });
  assert.equal((await finish(engine)).status, 'done');
  assert.deepEqual(ytdlp().at(-1)!.info.formats.map((format: any) => [format.url, format.vcodec, format.acodec]), [['https://cdn.test/v', 'h264', 'none'], ['https://cdn.test/a', 'none', 'aac']]);
  await engine.close();
});
test('the page session is asked for once, used for that one run, and never stands on a command line', async () => {
  const { engine, calls } = rig(call => {
    if (isPage(call)) return UNKNOWN;
    if (call.tool === 'ffprobe') return { out: probe([video(), audio()]) };
    if (call.args.includes('--dump-single-json')) return OURS.test(call.target) ? read(call.target) : REFUSED;
    return save(call);
  });
  const streams = [{ url: 'https://cdn.test/f.mp4', kind: 'file', sent: { authorization: 'Bearer secret-pass', cookie: 'a=b', 'x-bad\r\nname': '1', 'x-long': 'y'.repeat(5000) } }];
  await assert.rejects(engine.inspectPage(ask(streams)), (error: any) => error.code === 'needs-session');
  assert.equal(calls.some(call => call.cookies || OURS.test(call.target)), false, 'a pass that comes without the go-ahead is not used');
  const cookies = '# Netscape HTTP Cookie File\n.page.test\tTRUE\t/\tFALSE\t0\tvisit\tsecret-cookie\n';
  const [item] = await engine.inspectPage(ask(streams, { cookies }));
  assert.equal(item.url, 'https://cdn.test/f.mp4', 'no address of the relay is remembered');
  engine.enqueueDirect({ url: item.url, format: 'mp4', quality: 720, ref: item.ref, cookies, sent: [{ url: item.url, sent: streams[0].sent }] });
  assert.equal((await finish(engine)).status, 'done');
  assert.equal(calls.some(call => /secret/.test(call.args.join(' '))), false);
  assert.equal(calls.some(call => call.tool === 'yt-dlp' && /127\.0\.0\.1/.test(call.args.join(' '))), false, 'nor does the address that carries it: others on this PC can read a command line');
  assert.deepEqual(fs.readdirSync((engine as any).options.data).filter(name => name.startsWith('list-')), []);
  assert.match(calls.filter(call => call.tool === 'yt-dlp').at(-1)!.target, OURS);
  assert.deepEqual(fs.readdirSync((engine as any).leaseDirectory).filter(name => name.startsWith('lease-')), [], 'nothing of the session is left on the disk');
  assert.doesNotMatch(fs.readFileSync(path.join((engine as any).options.data, 'state.json'), 'utf8'), /secret/);
  await engine.close();
});
test('a small clip counts only when it is as long as what the player shows', async () => {
  const inspect = async (duration: number) => {
    const { engine } = rig(call => isPage(call) || !call.target.startsWith('https://cdn.test/') ? UNKNOWN : read(call.target, { duration: 9 }));
    try { return (await engine.inspectPage(ask([{ url: 'https://cdn.test/clip.webm', kind: 'maybe', unsure: true }], { players: [{ src: '', duration, live: false }] }))).length; }
    catch (error: any) { return error.code; } finally { await engine.close(); }
  };
  assert.equal(await inspect(9.1), 1);
  assert.equal(await inspect(300), 'unsupported');
});

// ---- half a file
// ---- films with adverts put into them, and the length of what is saved
const HEAD = '#EXTM3U\n#EXT-X-TARGETDURATION:50\n';
const CUT = `${HEAD}#EXT-X-MAP:URI="i.mp4"\n#EXTINF:10,\na.m4s\n#EXT-X-DISCONTINUITY\n#EXTINF:50,\nb.m4s\n#EXT-X-DISCONTINUITY\n#EXTINF:40,\nc.m4s\n#EXT-X-ENDLIST\n`;
const FILM = 'https://cdn.test/v/720.m3u8';
/** A server that answers a list, for as long as `run` takes. */
async function served(lists: Record<string, string | (() => string)>, run: (asked: string[]) => Promise<void>) {
  const real = globalThis.fetch, asked: string[] = [];
  globalThis.fetch = (async (url: any) => { asked.push(String(url)); const list = lists[String(url)]; return list ? new Response(typeof list === 'string' ? list : list()) : new Response('no', { status: 404 }); }) as any;
  try { await run(asked); } finally { globalThis.fetch = real; }
}
const oneFormat = (url: string) => { const format = { url, format_id: '0', protocol: 'm3u8_native', height: 720, vcodec: 'h264', acodec: 'aac' }; return read(url, { ...format, title: '720', duration: 100, formats: [format] }); };
const pieceNames = (call: Call) => argAfter(call.args, '-f').split(',').map(name => `source.${name}.mp4`);
/** What the tools answer for a film in three pieces. `lengths` of the saved pieces, and which of them are saved at all. */
const stitched = (seconds: (file: string) => number, saved = (names: string[]) => names) => (call: Call): Answer => {
  if (isPage(call)) return UNKNOWN;
  if (call.tool === 'ffprobe') return { out: probe([video(), audio()], seconds(call.target)) };
  if (call.args.includes('--dump-single-json')) return oneFormat(FILM);
  return call.tool === 'yt-dlp' && /-s0/.test(argAfter(call.args, '-f') ?? '') ? save(call, saved(pieceNames(call))) : save(call);
};
const whole = (file: string) => /-s0\./.test(file) ? 10 : /-s1\./.test(file) ? 50 : /-s2\./.test(file) ? 40 : 100;

test('a film with adverts put into it is saved piece by piece, each with all it needs, and joined in order', async () => {
  await served({ [FILM]: CUT }, async asked => {
    const { engine, ytdlp, calls } = rig(stitched(whole));
    const [item] = await engine.inspectPage(ask([{ url: FILM, kind: 'hls', text: CUT }]));
    engine.enqueueDirect({ url: item.url, title: item.title, format: 'mp4', quality: 720, ref: item.ref });
    const job = await finish(engine);
    assert.deepEqual([job.status, job.title], ['done', 'My film'], job.error ?? '');
    const { info, args } = ytdlp().at(-1)!;
    assert.equal(argAfter(args, '-f'), '0-s0,0-s1,0-s2');
    assert.deepEqual(info.formats.map((format: any) => /#EXTINF.*\n(\S+)/.exec(format.hls_media_playlist_data)![1]), ['a', 'b', 'c'].map(name => `https://cdn.test/v/${name}.m4s`));
    assert.ok(info.formats.every((format: any) => format.hls_media_playlist_data.includes('#EXT-X-MAP:URI="https://cdn.test/v/i.mp4"')), 'the header stands before every piece');
    assert.equal(asked.length, 1, 'the list is read once: the next visit may get other adverts');
    assert.equal(calls.filter(call => call.tool === 'ffmpeg' && call.args.includes('concat')).length, 1);
    await engine.close();
  });
});
test('what an earlier run left of a film counts only when the film is still cut the same way', async () => {
  let list = CUT;
  await served({ [FILM]: () => list }, async () => {
    let stop = true;
    const { engine, out } = rig(call => {
      const answer = stitched(whole)(call);
      return stop && call.tool === 'yt-dlp' && call.args.includes('--output') ? { files: answer.files!.slice(0, 2), fail: 'ERROR: HTTP Error 404: Not Found' } : answer;
    });
    const [item] = await engine.inspectPage(ask([{ url: FILM, kind: 'hls', text: CUT }]));
    const id = engine.enqueueDirect({ url: item.url, title: item.title, format: 'mp4', quality: 720, ref: item.ref });
    assert.equal((await finish(engine)).status, 'error');
    const work = path.join(out, `.mk-download-${id}`), left = () => fs.readdirSync(work).filter(name => name.startsWith('source.'));
    assert.deepEqual(left(), ['source.0-s0.mp4', 'source.0-s1.mp4']);
    const info = (engine as any).pieceInfo.bind(engine), relay = { at: (url: string) => url, real: (text: string) => text, list: async () => (await import('../electron/page-lists')).readPageList(list, FILM, { allowPrivate: false }) };
    await info(engine.jobs[0], work, undefined, undefined, relay);
    assert.equal(left().length, 2, 'the same cut: the pieces count');
    list = CUT.replace('a.m4s', 'other-advert.m4s');
    await info(engine.jobs[0], work, undefined, undefined, relay);
    assert.deepEqual(left(), [], 'another cut: they do not');
    stop = false;
    await engine.close();
  });
});
test('a piece that is missing or too short is never passed over: once more in one go, and then the plain truth', async () => {
  for (const [seconds, saved] of [[(file: string) => /-s1\./.test(file) ? 20 : /\.0-s\d\./.test(file) ? whole(file) : 60, (names: string[]) => names], [(file: string) => /\.0-s\d\./.test(file) ? whole(file) : 60, (names: string[]) => names.slice(1)]] as const) {
    await served({ [FILM]: CUT }, async () => {
      const { engine, ytdlp, calls } = rig(stitched(seconds, saved));
      const [item] = await engine.inspectPage(ask([{ url: FILM, kind: 'hls', text: CUT }]));
      engine.enqueueDirect({ url: item.url, title: item.title, format: 'mp4', quality: 720, ref: item.ref });
      const job = await finish(engine);
      assert.equal(job.status, 'error');
      assert.match(job.error!, /Only a part of this video/);
      assert.equal(ytdlp().filter(call => call.args.includes('--output')).length, 2);
      assert.equal(calls.filter(call => call.args.includes('concat')).length, 0);
      await engine.close();
    });
  }
});
test('a file shorter than its stream is not kept, wherever the download came from', async () => {
  await served({ [FILM]: LIST }, async () => {
    const short = (call: Call): Answer => isPage(call) ? UNKNOWN : call.tool === 'ffprobe' ? { out: probe([video(), audio()], 12) } : call.args.includes('--dump-single-json') ? oneFormat(FILM) : save(call);
    const { engine, ytdlp } = rig(short);
    const [item] = await engine.inspectPage(ask([{ url: FILM, kind: 'hls', text: LIST }]));
    engine.enqueueDirect({ url: item.url, title: item.title, format: 'mp4', quality: 720, ref: item.ref });
    assert.match((await finish(engine)).error ?? '', /Only a part of this video/);
    assert.equal(ytdlp().filter(call => call.args.includes('--output')).length, 1, 'a film in one piece is not fetched twice to end the same way');
    await engine.close();
    const typed = rig(call => call.args.includes('--output') ? { ...save(call), lines: [`META:${JSON.stringify({ title: 'x', duration: 100, extractor_key: 'Generic', manifest_url: FILM })}`, ...save(call).lines!] } : short(call));
    (typed.engine as any).register([{ id: 'x', url: FILM, title: 'T', site: 'Generic', heights: [720], hasAudio: true, hasVideo: true }], {}, false, true);
    typed.engine.enqueue([{ media: { id: 'x', url: FILM } as any, format: 'mp4', quality: 720 }]);
    assert.match((await finish(typed.engine)).error ?? '', /Only a part of this video/);
    await typed.engine.close();
  });
});
test('a length that only the page claims never refuses a good film', async () => {
  const url = 'https://site.test/article';
  const { engine } = rig(call => call.tool === 'ffprobe' ? { out: probe([video(), audio()], 24) } : { ...save(call), lines: [`META:${JSON.stringify({ title: 'A lesson', duration: 600, extractor_key: 'Generic' })}`, ...save(call).lines!] });
  (engine as any).register([{ id: 'x', url, title: 'A lesson', site: 'Generic', heights: [720], hasAudio: true, hasVideo: true, duration: 600 }], {}, false, false);
  engine.enqueue([{ media: { id: 'x', url } as any, format: 'mp4', quality: 720 }]);
  assert.equal((await finish(engine)).status, 'done');
  await engine.close();
});
test('a list nobody heard is asked for its words once: they tell the length and the adverts in it', async () => {
  const master = `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=9,RESOLUTION=1280x720\n${FILM}\n`, url = 'https://cdn.test/v/master.m3u8';
  await served({ [url]: master, [FILM]: CUT }, async asked => {
    const { engine, calls } = rig(call => isPage(call) ? UNKNOWN : call.tool === 'ffprobe' ? { out: { streams: [video(), audio()], format: { format_name: 'mov,mp4' } } } : { out: { id: 'x', title: 'x', extractor_key: 'Generic', formats: [{ url: FILM, format_id: '0', protocol: 'm3u8_native' }] } });
    const [item] = await engine.inspectPage(ask([{ url, kind: 'hls' }]));
    assert.deepEqual([asked, item.duration], [[url, FILM], 100]);
    assert.equal(calls.find(call => call.tool === 'ffprobe')!.target, 'https://cdn.test/v/i.mp4', 'the longest piece shows what the film is like, not the advert before it');
    assert.equal((engine as any).kept.get(item.ref).pieces, true);
    await engine.close();
  });
});

test('a DASH film whose advert has a period of its own is saved period by period, each with its picture and its sound', async () => {
  const url = 'https://cdn.test/v/film.mpd';
  const set = (kind: string, id: string, more = '') => `<AdaptationSet mimeType="${kind}/mp4"><SegmentTemplate media="${id}-$Number$.m4s" initialization="${id}-i.mp4" duration="50"/><Representation id="${id}" bandwidth="1"${more}/></AdaptationSet>`;
  const mpd = `<MPD type="static" mediaPresentationDuration="PT100S"><Period id="ad" duration="PT10S">${set('video', 'adv', ' height="720" width="1280"')}${set('audio', 'ada')}</Period><Period id="film" duration="PT90S">${set('video', 'fv', ' height="720" width="1280"')}${set('audio', 'fa')}</Period></MPD>`;
  const part = (kind: string, id: string, seconds: number) => ({ url, format_id: id, protocol: 'http_dash_segments', vcodec: kind === 'video' ? 'h264' : 'none', acodec: kind === 'audio' ? 'aac' : 'none', ...(kind === 'video' ? { height: 720 } : {}), fragment_base_url: 'https://cdn.test/v/', fragments: [{ path: `${id}-i.mp4` }, { path: `${id}-1.m4s`, duration: seconds }] });
  const film = [part('video', 'fv', 90), part('audio', 'fa', 90)], advert = [part('video', 'adv', 10), part('audio', 'ada', 10)];
  // From the panel, where the check has read the list, and as a link typed in, where only the saved file tells: its sound is the advert's.
  for (const typed of [false, true]) await served({ [url]: mpd }, async () => {
    const { engine, ytdlp, calls } = rig(call => {
      if (isPage(call)) return UNKNOWN;
      if (call.tool === 'ffprobe' && /source\.mp4$/.test(call.target)) return { out: probe([video({ duration: '100' }), audio({ duration: '10' })], 100) };
      if (call.tool === 'ffprobe') return { out: probe([video(), audio()], /-s0\./.test(call.target) ? 10 : /-s1\./.test(call.target) ? 90 : 100) };
      // yt-dlp takes the two periods for four formats of one film; given apart, each is a film.
      if (Array.isArray(call.info)) { assert.equal(call.info.length, 2); return { out: [advert, film].map(formats => JSON.stringify({ requested_formats: formats })).join('\n') }; }
      if (call.args.includes('--dump-single-json')) return { out: { id: 'x', title: 'x', extractor_key: 'Generic', duration: 100, formats: [...advert, ...film], ...(call.info || typed ? { requested_formats: film } : {}) } };
      if (call.tool === 'yt-dlp' && !call.info) return { ...save(call), lines: [`META:${JSON.stringify({ title: 'x', duration: 100, extractor_key: 'Generic', manifest_url: url })}`, ...save(call).lines!] };
      return call.tool === 'yt-dlp' ? save(call, ['source.0-s0+1-s0.mp4', 'source.0-s1+1-s1.mp4']) : save(call);
    });
    if (typed) {
      (engine as any).register([{ id: 'x', url, title: 'T', site: 'Generic', heights: [720], hasAudio: true, hasVideo: true }], {}, false, true);
      engine.enqueue([{ media: { id: 'x', url } as any, format: 'mp4', quality: 720 }]);
    } else {
      const [item] = await engine.inspectPage(ask([{ url, kind: 'dash', text: mpd }]));
      engine.enqueueDirect({ url: item.url, title: item.title, format: 'mp4', quality: 720, ref: item.ref });
    }
    assert.equal((await finish(engine)).status, 'done', engine.jobs[0].error ?? '');
    const { args, info } = ytdlp().at(-1)!;
    assert.equal(argAfter(args, '-f'), '0-s0+1-s0,0-s1+1-s1');
    assert.deepEqual(info.formats.map((format: any) => format.fragments.at(-1).url ?? format.fragments.at(-1).path).map((path: string) => path.split('/').pop()), ['adv-1.m4s', 'ada-1.m4s', 'fv-1.m4s', 'fa-1.m4s']);
    const join = calls.find(call => call.args.includes('concat'))!;
    assert.equal(argAfter(join.args, '-safe'), '0', 'the names of such pieces hold a +, which FFmpeg refuses otherwise');
    await engine.close();
  });
});
test('lengths in round numbers: a whole film that is shorter than its list says is kept', async () => {
  for (const [text, seconds, status] of [[LIST, 55, 'done'], [LIST, 20, 'error'], [LIST.replace('#EXTINF:50,\nb', '#EXTINF:49.5,\nb'), 55, 'error']] as const) await served({ [FILM]: text }, async () => {
    const { engine } = rig(call => isPage(call) ? UNKNOWN : call.tool === 'ffprobe' ? { out: probe([video(), audio()], seconds) } : call.args.includes('--dump-single-json') ? oneFormat(FILM) : save(call));
    const [item] = await engine.inspectPage(ask([{ url: FILM, kind: 'hls', text }]));
    engine.enqueueDirect({ url: item.url, title: item.title, format: 'mp4', quality: 720, ref: item.ref });
    assert.equal((await finish(engine)).status, status);
    await engine.close();
  });
});
test('a server out of breath when the pieces are read does not make half a film: it is asked again', async () => {
  let asked = 0;
  const real = globalThis.fetch;
  globalThis.fetch = (async () => ++asked === 1 ? new Response('busy', { status: 503 }) : new Response(CUT)) as any;
  try {
    const { engine, calls } = rig(stitched(whole));
    const [item] = await engine.inspectPage(ask([{ url: FILM, kind: 'hls', text: CUT }]));
    engine.enqueueDirect({ url: item.url, title: item.title, format: 'mp4', quality: 720, ref: item.ref });
    const job = await finish(engine);
    assert.deepEqual([job.status, asked, calls.filter(call => call.args.includes('concat')).length], ['done', 2, 1], job.error ?? '');
    await engine.close();
  } finally { globalThis.fetch = real; }
});
test('a sound that ends long before its picture is looked into once: when the list has no pieces, the film is so', async () => {
  await served({ [FILM]: LIST }, async () => {
    const { engine, ytdlp } = rig(call => isPage(call) ? UNKNOWN : call.tool === 'ffprobe' ? { out: probe([video({ duration: '100' }), audio({ duration: '30' })], 100) } : call.args.includes('--dump-single-json') ? oneFormat(FILM) : save(call));
    const [item] = await engine.inspectPage(ask([{ url: FILM, kind: 'hls', text: LIST }]));
    engine.enqueueDirect({ url: item.url, title: item.title, format: 'mp4', quality: 720, ref: item.ref });
    assert.equal((await finish(engine)).status, 'done');
    assert.ok(ytdlp().filter(call => call.args.includes('--output')).length <= 2);
    await engine.close();
  });
});

// ---- the cookies of a recording
test('cookies never stand on FFmpeg\'s command line: a plain stream that turns out to be live is read first and recorded through the relay', async () => {
  const url = 'https://cdn.test/channel', cookies = '# Netscape HTTP Cookie File\n.cdn.test\tTRUE\t/\tTRUE\t0\tvisit\tsecret-cookie\n';
  for (const known of [false, true]) {
    const { engine, ytdlp } = rig(call => {
      if (call.tool === 'ffprobe') return { out: probe([video(), audio()], 60) };
      if (call.args.includes('--dump-single-json')) return read(url, { is_live: true, formats: [{ url, format_id: '0', protocol: 'm3u8', height: 720, vcodec: 'h264', acodec: 'aac' }] });
      if (call.args.includes('--break-match-filters')) return { fail: 'x', code: 101 };
      return save(call);
    });
    engine.enqueueDirect({ url, title: 'Channel', format: 'mp4', quality: 720, cookies, ...(known ? { live: true } : {}) });
    const job = await finish(engine);
    assert.equal(job.status, 'done', job.error ?? '');
    const runs = ytdlp().filter(call => call.args.includes('--output')), last = runs.at(-1)!;
    if (!known) { const { args } = runs[0]; assert.deepEqual(args.flatMap((arg, at) => arg === '--break-match-filters' ? [args[at + 1]] : []), ['!is_live', 'extractor_key!=Generic']); }
    assert.equal(runs.length, known ? 1 : 2);
    assert.match(last.info.formats[0].url, /^http:\/\/127\.0\.0\.1:\d+\//, 'recorded through the relay, which adds the cookies itself');
    assert.equal(argAfter(last.args, '--downloader-args'), 'ffmpeg_i:-f hls');
    assert.equal(ytdlp().some(call => call.args.join(' ').includes('secret-cookie')), false);
    await engine.close();
  }
});

// ---- which films there are
const files = (length: (url: string) => number) => (call: Call): Answer => isPage(call) ? UNKNOWN : call.tool === 'ffprobe' ? { out: probe([video(), audio()], length(call.target)) } : read(call.target, { id: call.target, duration: length(call.target) });
test('films whose addresses differ only in the number of the film are two films, and the one that plays is on top', async () => {
  const { engine } = rig(files(url => url.endsWith('1') ? 24 : 31));
  const items = await engine.inspectPage(ask([1, 2].map(id => ({ url: `https://cdn.test/get_file?id=${id}`, kind: 'file' })), { players: [{ src: 'https://cdn.test/get_file?id=2', duration: 31 }, { src: 'https://cdn.test/get_file?id=1', duration: 24 }] }));
  assert.deepEqual(items.map(item => item.url), ['https://cdn.test/get_file?id=2', 'https://cdn.test/get_file?id=1']);
  await engine.close();
});
test('a page full of films does not push out the one that plays', async () => {
  const { engine } = rig(files(url => url.endsWith('film.mp4') ? 24 : 9));
  const streams = [...Array.from({ length: 20 }, (_, index) => ({ url: `https://cdn.test/card-${index}.mp4`, kind: 'file' })), { url: 'https://cdn.test/film.mp4', kind: 'file' }];
  const items = await engine.inspectPage(ask(streams, { players: [{ src: 'https://cdn.test/film.mp4', duration: 24 }, { src: 'https://cdn.test/card-1.mp4', duration: 9 }] }));
  assert.equal(items[0].url, 'https://cdn.test/film.mp4');
  await engine.close();
});
test('the film before counts again only when it is as long as what now plays', async () => {
  const streams = [{ url: 'https://cdn.test/new.mp4', kind: 'file' }, { url: 'https://cdn.test/ahead.mp4', kind: 'file', unsure: true }, { url: 'https://cdn.test/old.mp4', kind: 'file', unsure: true }];
  const lengths = (url: string) => url.includes('new') ? 17 : url.includes('ahead') ? 31 : 24;
  const offered = async (duration: number) => { const { engine } = rig(files(lengths)); try { return (await engine.inspectPage(ask(streams, { players: [{ src: '', duration }] }))).map(item => item.url.slice(17, -4)); } finally { await engine.close(); } };
  assert.deepEqual(await offered(31), ['ahead', 'new']);
  assert.deepEqual(await offered(17), ['new']);
});
test('a live channel is recorded as the list it is, whatever its address and type say; other films are left alone', async () => {
  const url = 'https://cdn.test/channel?n=1', list = LIST.replace('#EXT-X-ENDLIST\n', '');
  for (const [protocol, live, told] of [['m3u8', true, true], ['m3u8_native', false, false], ['https', true, false]] as const) {
    const { engine, ytdlp } = rig(call => isPage(call) ? UNKNOWN : call.tool === 'ffprobe' ? { out: probe([video(), audio()], 60) }
      : call.args.includes('--output') ? save(call) : read(call.target, { protocol, is_live: live, formats: [{ url: call.target, format_id: '0', protocol, height: 720, vcodec: 'h264', acodec: 'aac' }] }));
    const [item] = await engine.inspectPage(ask([{ url, kind: protocol === 'https' ? 'file' : 'hls', ...(protocol === 'https' ? {} : { text: list }) }], { players: [] }));
    engine.enqueueDirect({ url: item.url, title: item.title, format: 'mp4', quality: 720, ref: item.ref, live: item.isLive });
    await finish(engine);
    assert.equal(argAfter(ytdlp().at(-1)!.args, '--downloader-args') === 'ffmpeg_i:-f hls', told, protocol);
    await engine.close();
  }
});
test('the same film asked for twice is one download, also after the page was checked again', async () => {
  const { engine } = rig(call => call.args.includes('--output') ? {} : files(() => 24)(call));
  const add = async () => { const [item] = await engine.inspectPage(ask([{ url: 'https://cdn.test/f.mp4', kind: 'file' }])); return engine.enqueueDirect({ url: item.url, title: item.title, format: 'mp4', quality: 720, ref: item.ref }); };
  (engine as any).pump = () => {};
  assert.equal(await add(), await add());
  assert.equal(engine.jobs.length, 1);
  await engine.close();
});
test('an address on this PC that a list names is never asked, however it got into the check', async () => {
  const { engine, calls } = rig(call => isPage(call) ? UNKNOWN : call.tool === 'ffprobe' ? { out: probe([video(), audio()]) } : { out: { id: 'x', title: 'x', extractor_key: 'Generic', formats: [{ url: 'http://127.0.0.1:8080/admin', format_id: '0', protocol: 'https' }] } });
  await assert.rejects(engine.inspectPage(ask([{ url: 'https://cdn.test/f.mp4', kind: 'file' }])));
  assert.equal(calls.some(call => call.tool === 'ffprobe'), false);
  await engine.close();
});
test('a length that only the site claims is no reason to refuse its preview', async () => {
  const { engine } = rig(call => call.tool === 'ffprobe' ? { out: probe([video(), audio()], 30) } : save(call));
  (engine as any).register([{ id: 'x', url: 'https://site.test/v', title: 'T', site: 'SomeSite', heights: [720], hasAudio: true, hasVideo: true, duration: 3000 }], {}, false, true);
  engine.enqueue([{ media: { id: 'x', url: 'https://site.test/v' } as any, format: 'mp4', quality: 720 }]);
  assert.equal((await finish(engine)).status, 'done');
  await engine.close();
});
test('after a restart, a film that only the page could give says to open the page again', async () => {
  const { engine } = rig(call => {
    if (isPage(call)) return UNKNOWN;
    if (call.tool === 'ffprobe') return { out: probe([video(), audio()]) };
    if (call.args.includes('--dump-single-json')) return call.info ? read(call.info.url, { formats: [{ url: call.info.url, format_id: '0', protocol: 'm3u8_native' }] }) : GONE;
    return save(call);
  });
  const [item] = await engine.inspectPage(ask([{ url: 'https://cdn.test/once/abc', kind: 'hls', text: LIST }]));
  const id = engine.enqueueDirect({ url: item.url, format: 'mp4', quality: 720, ref: item.ref });
  await finish(engine);
  // What a new start finds: the job as it was written down, and no memory of the page.
  (engine as any).kept.clear(); (engine as any).contexts.clear();
  Object.assign(engine.jobs[0], { status: 'paused', filename: undefined });
  await wait(() => !(engine as any).active.size);
  engine.retry(id);
  const job = await finish(engine);
  assert.equal(job.status, 'error');
  assert.match(job.error!, /Open the page in your browser/);
  await engine.close();
});

test('the film the player shows comes before one whose length is another, and a list tells the length when its reader does not', async () => {
  const mpd = '<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT1M40S"><Period><AdaptationSet mimeType="video/mp4"><Representation id="1" bandwidth="1" height="720" width="1280" codecs="avc1.4d401f"><BaseURL>v.mp4</BaseURL></Representation></AdaptationSet></Period></MPD>';
  const { engine } = rig(call => {
    if (isPage(call)) return UNKNOWN;
    if (call.tool === 'ffprobe') return { out: probe([video(), audio()]) };
    return /before/.test(call.target) ? read(call.target, { duration: 130 }) : read(call.target, { duration: undefined, formats: [{ url: call.target, format_id: '0', protocol: 'http_dash_segments', height: 720, vcodec: 'h264', acodec: 'aac' }] });
  });
  const items = await engine.inspectPage(ask([{ url: 'https://cdn.test/before.m3u8', kind: 'hls' }, { url: 'https://cdn.test/film.mpd', kind: 'dash', text: mpd }]));
  assert.deepEqual(items.map(item => [item.url, item.duration]), [['https://cdn.test/film.mpd', 100], ['https://cdn.test/before.m3u8', 130]]);
  await engine.close();
});

// ---- a page that lies
test('a page that says nonsense, or names addresses of its own choosing, moves nothing but its own check', async () => {
  const { engine, calls } = rig(call => isPage(call) ? UNKNOWN : call.tool === 'ffprobe' ? { out: probe([video(), audio()]) } : GONE);
  const list = (part: string) => `#EXTM3U\n#EXT-X-TARGETDURATION:9\n#EXTINF:9,\n${part}\n#EXT-X-ENDLIST\n`;
  const inside = ['http://127.0.0.1:47613/v1/jobs', 'http://192.168.1.1/admin.ts', 'http://localhost/x.ts', 'http://[::1]/x.ts', 'file:///etc/passwd', 'concat:/etc/passwd|x.ts', 'data:video/mp2t;base64,AAAA', 'ftp://x.test/a.ts'];
  const streams = [
    null, 5, 'x', [], {}, { url: 5, kind: 'hls' }, { url: 'https://cdn.test/a', kind: 'exe' }, { url: `https://cdn.test/${'a'.repeat(20000)}`, kind: 'hls' }, JSON.parse('{"__proto__":{"allowPrivate":true},"url":"https://cdn.test/p","kind":"hls"}'),
    ...inside.map((part, index) => ({ url: `https://cdn.test/list-${index}`, kind: 'hls', text: list(part) })),
    { url: 'https://cdn.test/key', kind: 'hls', text: `#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="http://127.0.0.1:47613/v1/jobs"\n#EXTINF:9,\na.ts\n#EXT-X-ENDLIST\n` },
    ...inside.map(url => ({ url, kind: 'hls', text: list('https://cdn.test/a.ts') })),
  ];
  for (let at = 0; at < streams.length; at += 12) {
    const result = await engine.inspectPage(ask(streams.slice(at, at + 12), { players: at ? 'x' : [null, { src: 5, duration: 'x' }], pageTitle: { a: 1 } })).then(items => items, error => error);
    if (Array.isArray(result)) for (const item of result) assert.match(item.url, /^https:\/\/cdn\.test\//);
    else assert.ok(result.code, String(result?.stack));
  }
  const asked = calls.map(call => { const given = call.args.map(arg => arg.startsWith('data:') ? Buffer.from(arg.split(',')[1], 'base64').toString() : arg).join(' '); return `${given} ${JSON.stringify(call.info ?? '')} ${Buffer.from(/base64,([\w+/=]+)/.exec(JSON.stringify(call.info ?? ''))?.[1] ?? '', 'base64')}`; }).join('\n');
  assert.doesNotMatch(asked, /127\.0\.0\.1|192\.168|localhost|\[::1\]|file:\/\/|concat:|ftp:/);
  assert.equal(({} as any).allowPrivate, undefined);
  await engine.close();
});
test('a film of a check that the app no longer knows is refused, so that the page is checked again: its address alone may be half of it', async () => {
  const { engine, calls } = rig(call => call.tool === 'ffprobe' ? { out: probe([video(), audio()]) } : save(call));
  for (const ref of ['../../queue', '0b0e9b3e-1111-4222-8333-444455556666', 7]) assert.throws(() => engine.enqueueDirect({ url: 'https://cdn.test/a.mp4', format: 'mp4', quality: 720, ref }), (error: any) => error.code === 'check-again');
  assert.deepEqual([engine.jobs.length, calls.length], [0, 0]);
  engine.enqueueDirect({ url: 'https://cdn.test/a.mp4', format: 'mp4', quality: 720 });
  assert.equal((await finish(engine)).status, 'done', 'an address without a check is saved as before');
  await engine.close();
});
test('a download is made with the referer of its check, whatever the call for it says', async () => {
  for (const [referer, told] of [['', undefined], ['https://player.test/', 'https://player.test/']] as const) {
    let serverDown = false;
    const { engine, calls } = rig(call => serverDown ? GONE : isPage(call) ? UNKNOWN : call.tool === 'ffprobe' ? { out: probe([video(), audio()]) } : call.args.includes('--dump-single-json') ? read(call.target) : save(call));
    const [item] = await engine.inspectPage(ask([{ url: 'https://cdn.test/f.mp4', kind: 'file', referer }]));
    calls.length = 0;
    engine.enqueueDirect({ url: item.url, ref: item.ref, format: 'mp4', quality: 720, pageUrl: PAGE, referer: 'https://page.test/watch', userAgent: 'Test' });
    await finish(engine);
    const run = calls.find(call => call.tool === 'yt-dlp')!;
    assert.equal(run.args.includes('--referer') ? argAfter(run.args, '--referer') : undefined, told);
    assert.equal(engine.refererOf(engine.jobs[0].jobId), undefined, 'a job that is done has nothing left');
    // One that stopped goes on with the same, whatever the page says by then.
    serverDown = true;
    const jobId = engine.enqueueDirect({ url: item.url, ref: item.ref, format: 'mp4', quality: 360, pageUrl: PAGE, referer: 'https://page.test/watch', userAgent: 'Test' });
    assert.equal(engine.refererOf(jobId), referer);
    await finish(engine);
    calls.length = 0; serverDown = false;
    engine.retry(jobId, { referer: 'https://page.test/', userAgent: 'Test' });
    await finish(engine);
    const again = calls.find(call => call.tool === 'yt-dlp')!;
    assert.equal(again.args.includes('--referer') ? argAfter(again.args, '--referer') : undefined, told);
    await engine.close();
  }
});
test('a live list is read as one, though neither its name nor its type says so: ffprobe refuses it otherwise', async () => {
  const live = LIST.replace('#EXT-X-ENDLIST\n', ''), asked: string[][] = [];
  const check = async (url: string) => {
    const { engine } = rig(call => {
      if (isPage(call)) return UNKNOWN;
      if (call.tool !== 'ffprobe') return read(call.target, { is_live: true, duration: undefined, formats: [{ url: call.target, protocol: 'm3u8_native', ext: 'mp4' }] });
      asked.push(call.args);
      return /\.m3u8/.test(call.target) || argAfter(call.args, '-f') === 'hls' ? { out: { streams: [video(), audio({ sample_rate: '48000' })], format: { format_name: 'hls' } } } : { fail: 'Not detecting m3u8/hls with non standard extension and non standard mime type' };
    });
    const items = await engine.inspectPage(ask([{ url, kind: 'hls', text: live, frame: 0 }])).catch((error: any) => error.message);
    await engine.close();
    return Array.isArray(items) ? [items.length, items[0].isLive, items[0].hasAudio] : items;
  };
  assert.deepEqual(await check('https://cdn.test/channel?n=1'), [1, true, true]);
  assert.deepEqual(await check('https://cdn.test/live.m3u8?n=1'), [1, true, true]);
  assert.equal(asked.at(-1)!.includes('-f'), false, 'a list by its name is asked for as before');
});
test('a sound of its own beside a locked film is still offered; one as long as the locked film is its other half', async () => {
  const LOCK = '#EXT-X-KEY:METHOD=SAMPLE-AES-CTR,URI="data:text/plain;base64,AAAA",KEYFORMAT="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"\n', locked = LIST.replace('#EXTINF', `${LOCK}#EXTINF`);
  const film = { url: 'https://cdn.test/film.m3u8', kind: 'hls', text: locked, frame: 0 }, master = [{ url: 'https://cdn.test/all.m3u8', kind: 'hls', text: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720\nfilm.m3u8\n', frame: 0 }, film];
  const beside = async (duration: number, films: any[] = [film]) => {
    const { engine } = rig(call => isPage(call) ? UNKNOWN : call.tool === 'ffprobe' ? { out: probe([audio()]) } : read(call.target, { duration, formats: [{ url: call.target, vcodec: 'none', acodec: 'mp4a.40.2', protocol: 'm3u8_native' }] }));
    const answer = await engine.inspectPage(ask([{ url: 'https://radio.test/show.m3u8', kind: 'hls', text: LIST, frame: 0 }, ...films])).then((items: any[]) => items.length, (error: any) => error.code);
    await engine.close();
    return answer;
  };
  assert.deepEqual([await beside(100), await beside(1800)], ['protected', 1]);
  assert.deepEqual([await beside(100, master), await beside(1800, master)], ['protected', 1], 'its length is known from the list that a list of heights names');
});
test('another site is told no more of the page than a browser tells it, and nothing when the page asked for that', async () => {
  const seen = (call: Call) => call.args.includes('--referer') ? argAfter(call.args, '--referer') : '';
  for (const [referer, told] of [[undefined, 'https://page.test/'], ['', ''], ['https://player.test/e/1', 'https://player.test/e/1']] as const) {
    const { engine, calls } = rig(call => isPage(call) ? UNKNOWN : call.tool === 'ffprobe' ? { out: probe([video(), audio()]) } : call.args.includes('--dump-single-json') ? read(call.target) : save(call));
    const [item] = await engine.inspectPage(ask([{ url: 'https://cdn.test/f.mp4', kind: 'file', ...(referer === undefined ? {} : { referer }) }]));
    assert.equal(seen(calls.find(call => call.target.includes('f.mp4'))!), told, 'the check');
    calls.length = 0;
    engine.enqueueDirect({ url: item.url, ref: item.ref, format: 'mp4', quality: 720, pageUrl: PAGE, ...(referer === undefined ? {} : { referer }) });
    await finish(engine);
    assert.equal(seen(calls.find(call => call.tool === 'yt-dlp')!), told, 'the download');
    await engine.close();
  }
});
test('a locked list is answered with the lock, and nothing of it is fetched: from its words, from a list it names, from a server only the app asks', async t => {
  const LOCK = '#EXT-X-KEY:METHOD=SAMPLE-AES-CTR,URI="data:text/plain;base64,AAAA",KEYFORMAT="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"\n', locked = LIST.replace('#EXTINF', `${LOCK}#EXTINF`), master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nv.m3u8\n';
  const site = http.createServer((request, response) => response.end(request.url === '/v.m3u8' ? locked : master));
  await new Promise<void>(resolve => site.listen(0, '127.0.0.1', resolve));
  t.after(() => { site.closeAllConnections(); site.close(); });
  const home = `http://127.0.0.1:${(site.address() as any).port}`;
  for (const [streams, extra] of [
    [[{ url: 'https://cdn.test/film.m3u8', kind: 'hls', text: locked }]],
    [[{ url: 'mk-list:1', kind: 'hls', text: locked.replaceAll(/^(?=[ab]\.ts)/gm, 'https://cdn.test/') }]],
    [[{ url: 'https://cdn.test/v.m3u8', kind: 'hls', text: locked, track: 'video/mp4', fed: true }, { url: 'https://cdn.test/sound.m3u8', kind: 'hls', text: LIST, track: 'audio/mp4', fed: true }]],
    [[{ url: 'https://cdn.test/master.m3u8', kind: 'hls', text: master }, { url: 'https://cdn.test/v.m3u8', kind: 'hls', text: locked }]],
    [[{ url: `${home}/master.m3u8`, kind: 'hls' }], { pageUrl: `${home}/` }],
  ] as [any[], any?][]) {
    const { engine, calls } = rig(call => isPage(call) || (call.target.startsWith('http') && !/m3u8/.test(call.target)) ? UNKNOWN : read('https://cdn.test/v.m3u8', { formats: [{ url: 'https://cdn.test/v.m3u8', format_id: '0', protocol: 'm3u8_native', ...(/sound/.test(call.target) ? { vcodec: 'none', acodec: 'aac' } : { height: 720, vcodec: 'h264', acodec: 'aac' }) }] }));
    (engine as any).options.allowPrivateTargets = Boolean(extra);
    await assert.rejects(engine.inspectPage(ask(streams, extra)), (error: any) => error.code === 'protected', JSON.stringify(streams));
    assert.deepEqual(calls.filter(call => /v\.m3u8|master/.test(call.target)), [], 'no tool is given the film');
    await engine.close();
  }
});
test('two lists read side by side share one relay, and no way out of a check leaves one behind', async t => {
  const open = new Set<http.Server>(), { listen, close } = http.Server.prototype as any;
  t.mock.method(http.Server.prototype as any, 'listen', function (this: any, ...args: any[]) { open.add(this); return listen.apply(this, args); });
  t.mock.method(http.Server.prototype as any, 'close', function (this: any, ...args: any[]) { open.delete(this); return close.apply(this, args); });
  t.after(() => { for (const left of [...open]) { left.closeAllConnections(); close.call(left); } });
  const plain = (call: Call) => isPage(call) ? UNKNOWN : call.tool === 'ffprobe' ? { out: probe([video(), audio()]) } : read(call.target);
  // The first list came with its words, so the two after it are the first that the app asks for itself.
  const several = [1, 2, 3, 4, 5].map(number => ({ url: `https://cdn.invalid/${number}/list.m3u8`, kind: 'hls', ...(number === 1 ? { text: LIST } : {}) }));
  const { engine } = rig(plain);
  await engine.inspectPage(ask(several)).catch(() => {});
  assert.equal(open.size, 0);
  for (const after of [0, 2, 5, 10, 20, 40]) {
    const stopped = new AbortController(), check = engine.inspectPage(ask(several), { signal: stopped.signal }).catch(() => {});
    setTimeout(() => stopped.abort(), after);
    await check;
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(open.size, 0, `stopped after ${after} ms`);
  }
  // The relay of a probe, when something goes wrong between its start and its use.
  const bare = (call: Call) => isPage(call) ? UNKNOWN : call.tool === 'ffprobe' ? { fail: 'x' } : read(call.target, { formats: [{ url: call.target, format_id: '1', protocol: 'https' }] });
  const other = rig(bare);
  (other.engine as any).options.auth = async () => ({ args: [], cookieHeader: () => 'a=b', dispose() {} });
  await other.engine.inspectPage(ask([{ url: 'https://cdn.test/f.mp4', kind: 'file' }])).catch(() => {});
  assert.equal(open.size, 0);
  await engine.close(); await other.engine.close();
});
test('a server that names a robot check has answered: no second try, no session, and the page\'s words are not used past it', async () => {
  const { engine, calls } = rig(call => isPage(call) ? UNKNOWN : call.tool === 'ffprobe' ? { out: probe([video(), audio()]) } : call.info ? read(call.info.url) : { fail: 'ERROR: [generic] Got HTTP Error 403 caused by Cloudflare anti-bot challenge; try again with --extractor-args "generic:impersonate"' });
  for (const cookies of [undefined, '# Netscape HTTP Cookie File\n']) {
    calls.length = 0;
    await assert.rejects(engine.inspectPage(ask([{ url: 'https://cdn.test/film.m3u8', kind: 'hls', text: LIST }], cookies ? { cookies } : {})), (error: any) => error.code === 'failed' && /blocked this request/.test(error.message));
    assert.deepEqual(calls.filter(call => !isPage(call)).map(call => [call.target.includes('film.m3u8'), Boolean(call.info), call.args.includes('--impersonate')]), [[true, false, false]]);
  }
  await engine.close();
});

test('a check ends before the panel stops waiting for it, whatever the page\'s servers do', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mk-tab-'));
  let runs = 0, running = 0;
  const spawn: any = () => { const child: any = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); runs++; running++; child.kill = () => { running--; child.stdout.end(); child.stderr.end(); setImmediate(() => child.emit('close', 1)); }; return child; };
  const engine = new Engine({ tools: directory, data: path.join(directory, 'data'), downloads: directory, spawn });
  let end = '';
  engine.inspectPage(ask(Array.from({ length: 16 }, (_, index) => ({ url: `https://cdn.test/${index}.mp4`, kind: 'file' })))).then(() => { end = 'read'; }, (error: any) => { end = error.message; });
  let seconds = 0;
  for (; !end && seconds < 1500; seconds += 5) { t.mock.timers.tick(5000); for (let turn = 0; turn < 12; turn++) await new Promise(resolve => setImmediate(resolve)); }
  assert.match(end, /timed out/i);
  assert.ok(seconds <= 175, `${seconds} s`);
  assert.equal(running, 0, 'no tool goes on');
  assert.ok(runs < 10);
});
test('an advert in a frame cannot say anything about the page\'s film: neither its length nor that it is a part of the advert', async () => {
  const film = 'https://cdn.test/v/master.m3u8', small = 'https://cdn.test/v/360.m3u8', evil = 'https://ads.test/m.m3u8';
  const master = `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=9,RESOLUTION=640x360\n${small}\n`;
  const { engine } = rig(call => isPage(call) ? UNKNOWN : call.tool === 'ffprobe' ? { out: probe([video(), audio()]) } : read(call.target, { duration: undefined, id: call.target, formats: [{ url: call.target.startsWith('data:') ? small : call.target, format_id: '0', protocol: 'm3u8_native', height: 360, vcodec: 'h264', acodec: 'aac' }] }));
  const items = await engine.inspectPage(ask([
    { url: evil, kind: 'hls', frame: 7, text: `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=9,RESOLUTION=1920x1080\nhttps://ads.test/ad.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=640x360\n${film}\n` },
    { url: `${small}?token=1`, kind: 'hls', frame: 7, text: '#EXTM3U\n#EXTINF:36000,\nhttps://ads.test/a.ts\n#EXT-X-ENDLIST\n' },
    { url: film, kind: 'hls', frame: 0, text: master }, { url: small, kind: 'hls', frame: 0, text: LIST },
  ], { players: [{ src: '', duration: 100, live: false, frame: 0 }] }));
  assert.deepEqual([items[0].url, items[0].duration], [film, 100]);
  await engine.close();
});
test('a new player in the old one\'s place whose film cannot be found: the film before it is not offered under the new title', async () => {
  const before = { url: 'https://cdn.test/one.m3u8', kind: 'hls', frame: 0, before: true, text: LIST.replace(/50,/g, '50.3,') };
  const { engine } = rig(call => isPage(call) ? UNKNOWN : call.tool === 'ffprobe' ? { out: probe([video(), audio()]) } : read('https://cdn.test/one.m3u8', { duration: 100 }));
  await assert.rejects(engine.inspectPage(ask([before], { players: [{ src: '', duration: 1800, live: false, frame: 0 }] })), (error: any) => error.code === 'unsupported');
  await assert.rejects(engine.inspectPage(ask([{ ...before, before: undefined, unsure: true }], { players: [{ src: '', duration: 100, live: false, frame: 0 }] })), (error: any) => error.code === 'unsupported', 'yt-dlp says 100 s, the list 100.6: the exact length counts');
  assert.equal((await engine.inspectPage(ask([before], { players: [{ src: '', duration: 100.6, live: false, frame: 0 }] }))).length, 1, 'the same film in a new player');
  await engine.close();
});
test('a list that a page writes into an address is not taken for one the app has checked', async () => {
  const inside = `data:application/vnd.apple.mpegurl;base64,${Buffer.from('#EXTM3U\n#EXTINF:4,\nhttp://192.168.1.1/x\n#EXT-X-ENDLIST\n').toString('base64')}`;
  const { engine, calls } = rig(call => call.tool === 'ffprobe' ? { out: probe([video(), audio()]) } : { out: { id: 'x', title: 'x', extractor_key: 'Generic', formats: [{ url: inside, format_id: '0', protocol: 'm3u8_native' }] } });
  await engine.inspect('https://page.test/x').catch(() => undefined);
  assert.equal(calls.some(call => call.tool === 'ffprobe'), false);
  await engine.close();
});
