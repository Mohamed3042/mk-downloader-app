import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AD_HOSTS, isPrivateHost, requestVerdict, isAdUrl, isAdHost, isDoubtful, classifyResponse, headerValue, responseBytes, embedPage, isVariantPlaylist,
  rankCandidates, extractFromHtml, chromeUserAgent, type Candidate
} from '../electron/sniff-rules';

const KB = 1024;
const MB = 1024 * KB;
const cand = (url: string, extra: Partial<Candidate> = {}): Candidate => ({ url, referer: 'https://site.example/p', kind: 'media', seq: 0, ...extra });

test('private and local hosts are recognised in every spelling', () => {
  for (const host of ['localhost', 'app.localhost', '127.0.0.1', '127.9.9.9', '0.0.0.0', '10.1.2.3', '172.16.0.1', '172.31.255.255',
    '192.168.1.1', '169.254.169.254', '100.64.0.1', '[::1]', '::1', '[fc00::1]', '[fd12:3456::1]', '[fe80::1]', '[::ffff:127.0.0.1]',
    'printer.local', 'nas.lan', 'db.internal', 'intranet', 'host.internal.']) {
    assert.equal(isPrivateHost(host), true, host);
  }
  for (const host of ['example.com', '172.15.0.1', '172.32.0.1', '8.8.8.8', '192.169.0.1', 'cdn.example.co.uk', '[2606:4700::1111]', 'localhost.example.com']) {
    assert.equal(isPrivateHost(host), false, host);
  }
});

test('request verdicts: only http(s) navigates, private hosts and other schemes are cancelled', () => {
  assert.equal(requestVerdict('https://example.com/a', { type: 'mainFrame' }).allow, true);
  assert.equal(requestVerdict('http://example.com/a', { type: 'subFrame' }).allow, true);
  for (const url of ['file:///C:/Windows/win.ini', 'mkdownloader://open', 'mkmedia://saved/1', 'chrome://gpu', 'ftp://example.com/x', 'devtools://devtools/x', 'chrome-extension://abc/x.js']) {
    assert.equal(requestVerdict(url, { type: 'mainFrame' }).allow, false, url);
    assert.equal(requestVerdict(url, { type: 'xhr' }).allow, false, url);
  }
  assert.equal(requestVerdict('data:text/html,<h1>x</h1>', { type: 'mainFrame' }).allow, false);
  assert.equal(requestVerdict('data:text/html,<h1>x</h1>', { type: 'subFrame' }).allow, false);
  assert.equal(requestVerdict('data:image/png;base64,AAAA', { type: 'image' }).allow, true);
  assert.equal(requestVerdict('blob:https://example.com/uuid', { type: 'media' }).allow, true);
  assert.equal(requestVerdict('blob:https://example.com/uuid', { type: 'mainFrame' }).allow, false);
  assert.equal(requestVerdict('wss://example.com/socket', { type: 'webSocket' }).allow, true);
  assert.equal(requestVerdict('ws://127.0.0.1:9/socket', { type: 'webSocket' }).allow, false);
  for (const url of ['http://localhost:3000/', 'http://127.0.0.1/', 'http://192.168.0.10/x.mp4', 'http://[::1]/', 'http://10.0.0.1/', 'http://169.254.169.254/latest/meta-data', 'http://2130706433/', 'http://0x7f.1/']) {
    assert.equal(requestVerdict(url, { type: 'xhr' }).allow, false, url);
  }
});

test('the loopback allowance is exact: only the listed origins, and only when passed in', () => {
  const allowOrigins = ['http://127.0.0.1:5555'];
  assert.equal(requestVerdict('http://127.0.0.1:5555/page', { type: 'mainFrame', allowOrigins }).allow, true);
  assert.equal(requestVerdict('http://127.0.0.1:5556/page', { type: 'mainFrame', allowOrigins }).allow, false);
  assert.equal(requestVerdict('http://localhost:5555/page', { type: 'mainFrame', allowOrigins }).allow, false);
  assert.equal(requestVerdict('http://127.0.0.1:5555/page', { type: 'mainFrame' }).allow, false);
});

test('ads are recognised by host and by path, including the IMA preroll', () => {
  assert.equal(isAdUrl('https://pubads.g.doubleclick.net/ondemand/hls/x.m3u8'), true);
  assert.equal(isAdUrl('https://imasdk.googleapis.com/js/sdkloader/ima3.js'), true);
  assert.equal(isAdUrl('https://r4---sn-abc.gvt1.com/videoplayback/x.mp4'), true);
  assert.equal(isAdUrl('https://rr3---sn-abc.c.2mdn.net/videoplayback/id/73d0/source/web_video_ads/x'), true);
  assert.equal(isAdUrl('https://cdn.example.com/dclk_video_ads/preroll1080.mp4'), true);
  assert.equal(isAdUrl('https://cdn.example.com/dclk_video_ads_v2/x.mp4'), true);
  assert.equal(isAdUrl('https://cdn.example.com/vast/creative.mp4'), true);
  assert.equal(isAdUrl('https://cdn.example.com/media/preroll/clip.mp4'), true);
  assert.equal(isAdUrl('https://media.example.com/videos/oceans.mp4'), false);
  assert.equal(isAdUrl('https://media.example.com/uploads/head/clip.mp4'), false);
  assert.equal(isAdUrl('https://media.example.com/news/ladder.mp4'), false);
});

test('a page or frame is judged by its host only, never by a path like /news/ad-week', () => {
  assert.equal(isAdHost('https://news.example.com/news/ad-week/story'), false);
  assert.equal(isAdHost('https://securepubads.g.doubleclick.net/pagead/x.html'), true);
});

test('responses: manifests and files count, segments, ads and web assets do not', () => {
  assert.equal(classifyResponse({ url: 'https://c.example/v/master.m3u8', type: 'xhr', mime: 'application/vnd.apple.mpegurl' }), 'hls');
  assert.equal(classifyResponse({ url: 'https://c.example/v/play?id=1', type: 'xhr', mime: 'application/x-mpegURL; charset=utf-8' }), 'hls');
  assert.equal(classifyResponse({ url: 'https://c.example/v/manifest.mpd', type: 'xhr', mime: 'application/dash+xml' }), 'dash');
  assert.equal(classifyResponse({ url: 'https://c.example/oceans.mp4', type: 'media', mime: 'video/mp4', bytes: 5 * MB }), 'file');
  assert.equal(classifyResponse({ url: 'https://c.example/stream?id=3', type: 'media', mime: 'video/webm' }), 'file');
  assert.equal(classifyResponse({ url: 'https://c.example/song.mp3', type: 'media', mime: 'audio/mpeg', bytes: 3 * MB }), 'file');
  assert.equal(classifyResponse({ url: 'https://c.example/clip.mp4', type: 'other', mime: '', bytes: 3 * MB }), 'file');
  assert.equal(classifyResponse({ url: 'https://c.example/seg-1.ts', type: 'xhr', mime: 'video/mp2t' }), null);
  assert.equal(classifyResponse({ url: 'https://c.example/chunk0001.m4s', type: 'xhr', mime: 'video/iso.segment' }), null);
  assert.equal(classifyResponse({ url: 'https://c.example/video/segment-12.mp4', type: 'xhr', mime: 'video/mp4', bytes: 2 * MB }), null);
  assert.equal(classifyResponse({ url: 'https://c.example/bg.mp4', type: 'media', mime: 'video/mp4', bytes: 20 * KB }), null);
  assert.equal(classifyResponse({ url: 'https://c.example/x.mp4', type: 'media', mime: 'text/html' }), null);
  assert.equal(classifyResponse({ url: 'https://c.example/logo.png', type: 'image', mime: 'image/png' }), null);
  assert.equal(classifyResponse({ url: 'https://c.example/app.js?v=x.mp4', type: 'script', mime: 'text/javascript' }), null);
  assert.equal(classifyResponse({ url: 'https://c.example/data.json', type: 'xhr', mime: 'application/json' }), null);
  assert.equal(classifyResponse({ url: 'https://c.example/oceans.mp4', type: 'media', mime: 'video/mp4', status: 404 }), null);
  assert.equal(classifyResponse({ url: 'https://c.example/oceans.mp4', type: 'media', mime: 'video/mp4', status: 206, bytes: 4 * MB }), 'file');
  assert.equal(classifyResponse({ url: 'https://r1.gvt1.com/edgedl/ads.mp4', type: 'media', mime: 'video/mp4', bytes: 4 * MB }), null);
  assert.equal(classifyResponse({ url: 'file:///C:/x.mp4', type: 'media', mime: 'video/mp4' }), null);
});

test('response headers: case-insensitive lookup, Content-Range total beats Content-Length', () => {
  const headers = { 'Content-Type': ['video/mp4; codecs="avc1"'], 'content-length': ['1024'], 'Content-Range': ['bytes 0-1023/9000000'] };
  assert.equal(headerValue(headers, 'content-type'), 'video/mp4; codecs="avc1"');
  assert.equal(responseBytes(headers), 9000000);
  assert.equal(responseBytes({ 'Content-Length': '777' }), 777);
  assert.equal(responseBytes({}), undefined);
});

test('embeds: the known players become one page URL each', () => {
  assert.deepEqual(embedPage('https://www.youtube.com/embed/a1b2C3d4E5F?rel=0'), { url: 'https://www.youtube.com/watch?v=a1b2C3d4E5F', site: 'YouTube' });
  assert.deepEqual(embedPage('https://www.youtube-nocookie.com/embed/a1b2C3d4E5F'), { url: 'https://www.youtube.com/watch?v=a1b2C3d4E5F', site: 'YouTube' });
  assert.equal(embedPage('https://www.youtube.com/embed/a1b2C3d4E5F?controls=0&loop=1&mute=1'), null);
  assert.equal(embedPage('https://www.youtube.com/embed/videoseries?list=PL1'), null);
  assert.deepEqual(embedPage('https://player.vimeo.com/video/123456789?h=abc'), { url: 'https://player.vimeo.com/video/123456789?h=abc', site: 'Vimeo' });
  assert.equal(embedPage('https://player.vimeo.com/video/123456789?background=1'), null);
  assert.deepEqual(embedPage('https://www.dailymotion.com/embed/video/x8abcd'), { url: 'https://www.dailymotion.com/video/x8abcd', site: 'Dailymotion' });
  assert.deepEqual(embedPage('https://geo.dailymotion.com/player/xabc.html?video=x9zz'), { url: 'https://www.dailymotion.com/video/x9zz', site: 'Dailymotion' });
  assert.deepEqual(embedPage('https://players.brightcove.net/1234567890001/default_default/index.html?videoId=6370001'), { url: 'https://players.brightcove.net/1234567890001/default_default/index.html?videoId=6370001', site: 'Brightcove' });
  assert.equal(embedPage('https://players.brightcove.net/1234567890001/default_default/index.html'), null);
  assert.deepEqual(embedPage('https://www.facebook.com/plugins/video.php?href=https%3A%2F%2Fwww.facebook.com%2Fpage%2Fvideos%2F123%2F&show_text=0'), { url: 'https://www.facebook.com/page/videos/123/', site: 'Facebook' });
  assert.equal(embedPage('https://www.facebook.com/plugins/like.php?href=https%3A%2F%2Fexample.com'), null);
  assert.deepEqual(embedPage('https://cdn.jwplayer.com/players/AbCdEf12-GhIjKl34.html'), { url: 'https://cdn.jwplayer.com/players/AbCdEf12-GhIjKl34.html', site: 'JW Player' });
  assert.deepEqual(embedPage('https://cdn.jwplayer.com/previews/AbCdEf12'), { url: 'https://cdn.jwplayer.com/previews/AbCdEf12', site: 'JW Player' });
  assert.equal(embedPage('https://cdn.jwplayer.com/libraries/abc123.js'), null);
  assert.deepEqual(embedPage('https://streamable.com/e/abc12'), { url: 'https://streamable.com/abc12', site: 'Streamable' });
  assert.deepEqual(embedPage('https://rumble.com/embed/v5abcde/?pub=4'), { url: 'https://rumble.com/embed/v5abcde/?pub=4', site: 'Rumble' });
  assert.deepEqual(embedPage('https://www.tiktok.com/embed/v2/7123456789012345678'), { url: 'https://www.tiktok.com/embed/7123456789012345678', site: 'TikTok' });
  assert.deepEqual(embedPage('https://www.tiktok.com/player/v1/7123456789012345678?controls=1'), { url: 'https://www.tiktok.com/embed/7123456789012345678', site: 'TikTok' });
  assert.equal(embedPage('https://ads.example.com/frame.html'), null);
  assert.equal(embedPage('http://127.0.0.1/embed/video/x'), null);
  assert.equal(embedPage('not a url'), null);
});

test('HLS variants are told from master playlists', () => {
  for (const url of ['https://c.example/v/720p/index.m3u8', 'https://c.example/v/chunklist_w123.m3u8', 'https://c.example/v/index_3.m3u8', 'https://c.example/v/media_1.m3u8',
    'https://c.example/v/video_1080p.m3u8', 'https://c.example/v/1920x1080/playlist.m3u8']) {
    assert.equal(isVariantPlaylist(url), true, url);
  }
  for (const url of ['https://c.example/v/master.m3u8', 'https://c.example/v/index.m3u8', 'https://c.example/v/playlist.m3u8', 'https://stream.mux.com/abc.m3u8', 'https://c.example/v/stream.m3u8?x=1']) {
    assert.equal(isVariantPlaylist(url), false, url);
  }
});

test('ranking: masters and full files before variants, media before embeds, deduped, at most 8', () => {
  const ranked = rankCandidates([
    cand('https://c.example/v/720p/index.m3u8', { seq: 1 }),
    cand('https://www.youtube.com/watch?v=aaaaaaaaaaa', { kind: 'page', seq: 2 }),
    cand('https://c.example/v/master.m3u8', { seq: 3 }),
    cand('https://c.example/clip.mp4', { seq: 4 }),
    cand('https://c.example/clip.mp4#t=1', { seq: 5 }),
    cand('https://c.example/other.mp4', { seq: 6 })
  ]);
  assert.deepEqual(ranked.map(item => item.url), [
    'https://c.example/v/master.m3u8', 'https://c.example/clip.mp4', 'https://c.example/other.mp4',
    'https://c.example/v/720p/index.m3u8', 'https://www.youtube.com/watch?v=aaaaaaaaaaa'
  ]);
  const many = Array.from({ length: 20 }, (_, index) => cand(`https://c.example/f${index}.mp4`, { seq: index }));
  assert.equal(rankCandidates(many).length, 8);
  assert.equal(rankCandidates(many)[0].url, 'https://c.example/f0.mp4');
  assert.deepEqual(rankCandidates([]), []);
});

test('ranking keeps embeds out of the way of a long media list', () => {
  const many = [...Array.from({ length: 10 }, (_, index) => cand(`https://c.example/f${index}.mp4`, { seq: index })), cand('https://player.vimeo.com/video/1', { kind: 'page', seq: 99 })];
  const ranked = rankCandidates(many);
  assert.equal(ranked.length, 8);
  assert.equal(ranked[ranked.length - 1].kind, 'page');
});

test('page markup: JSON-LD VideoObject, og:video, twitter:player:stream and a Brightcove embed', () => {
  const html = `<html><head>
    <meta property="og:video" content="/media/og.mp4">
    <meta property="og:video:secure_url" content="https://cdn.example.com/og-secure.mp4">
    <meta property="og:video:url" content="https://www.youtube.com/embed/a1b2C3d4E5F">
    <meta name="twitter:player:stream" content="https://cdn.example.com/tw.mp4">
    <meta property="og:title" content="A &amp; B">
    <script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"NewsArticle"},{"@type":"VideoObject","contentUrl":"https://cdn.example.com/ld.mp4","embedUrl":"https://player.vimeo.com/video/42"}]}</script>
    <script type="application/ld+json">{ broken json</script>
    </head><body>
    <iframe src="https://players.brightcove.net/1234567890001/default_default/index.html?videoId=6370001&amp;autoplay=true"></iframe>
    <iframe src="https://ads.example.com/x.html"></iframe>
    <iframe src="http://192.168.1.2/embed.html"></iframe>
    </body></html>`;
  const found = extractFromHtml(html, 'https://news.example.com/story/1');
  const byUrl = new Map(found.map(item => [item.url, item.kind]));
  assert.equal(byUrl.get('https://news.example.com/media/og.mp4'), 'media');
  assert.equal(byUrl.get('https://cdn.example.com/og-secure.mp4'), 'media');
  assert.equal(byUrl.get('https://cdn.example.com/tw.mp4'), 'media');
  assert.equal(byUrl.get('https://cdn.example.com/ld.mp4'), 'media');
  assert.equal(byUrl.get('https://www.youtube.com/watch?v=a1b2C3d4E5F'), 'page');
  assert.equal(byUrl.get('https://player.vimeo.com/video/42'), 'page');
  assert.equal(byUrl.get('https://players.brightcove.net/1234567890001/default_default/index.html?videoId=6370001&autoplay=true'), 'page');
  assert.equal(found.some(item => /ads\.example|192\.168/.test(item.url)), false);
  assert.equal(found.length, 7);
});

test('page markup: a Brightcove embed written into a script string is found, junk is ignored', () => {
  const html = `<script>var cfg={"embed":"https:\\/\\/players.brightcove.net\\/1234567890001\\/abc_default\\/index.html?videoId=6371234"};</script>
    <meta property="og:video" content="javascript:alert(1)"><meta property="og:video" content="ftp://x/y.mp4">
    <script type="application/ld+json">{"@type":["VideoObject"],"contentUrl":"file:///C:/x.mp4"}</script>`;
  const found = extractFromHtml(html, 'https://news.example.com/');
  assert.deepEqual(found.map(item => item.url), ['https://players.brightcove.net/1234567890001/abc_default/index.html?videoId=6371234']);
  assert.deepEqual(extractFromHtml('', 'https://x.example/'), []);
});

test('the user agent looks like Chrome and carries no Electron or app tokens', () => {
  for (const platform of ['win32', 'darwin', 'linux'] as const) {
    const agent = chromeUserAgent(platform, '134.0.6998.205');
    assert.match(agent, /^Mozilla\/5\.0 \(.+\) AppleWebKit\/537\.36 \(KHTML, like Gecko\) Chrome\/134\.0\.0\.0 Safari\/537\.36$/);
    assert.doesNotMatch(agent, /Electron|MK Downloader|mk-downloader/i);
  }
});

// ---- more cases ------------------------------------------------------------------------------------------------

import { dnsVerdict, dropUrls, sameOrigin } from '../electron/sniff-rules';

test('dns verdict: only a clean public answer counts as public; failure, timeout, empty and private are refused', () => {
  assert.equal(dnsVerdict({ endpoints: [{ address: '93.184.216.34' }, { address: '2606:2800:220:1::1' }] }), 'public');
  assert.equal(dnsVerdict(undefined), 'unknown'); // lookup failed or timed out
  assert.equal(dnsVerdict({ endpoints: [] }), 'unknown'); // NODATA
  assert.equal(dnsVerdict({}), 'unknown');
  assert.equal(dnsVerdict({ endpoints: [{ address: '93.184.216.34' }, { address: '192.168.1.1' }] }), 'private');
  assert.equal(dnsVerdict({ endpoints: [{ address: '127.0.0.1' }] }), 'private');
});

test('same origin helper for cross-origin subframe navigations', () => {
  assert.equal(sameOrigin('https://a.example/x', 'https://a.example/y?z'), true);
  assert.equal(sameOrigin('https://a.example/x', 'https://ads.example/y'), false);
  assert.equal(sameOrigin('https://a.example/x', 'http://a.example/x'), false);
  assert.equal(sameOrigin('https://a.example/x', ''), false);
  assert.equal(sameOrigin('https://a.example/x', 'about:blank'), false);
});

test('declared video wins over an incidental network file; a hero loop dropped by URL is gone', () => {
  const ranked = rankCandidates([cand('https://cdn.example/other.mp4', { seq: 0 }), cand('https://cdn.example/declared.mp4', { seq: 5, declared: true })]);
  assert.equal(ranked[0].url, 'https://cdn.example/declared.mp4');
  const kept = dropUrls([cand('https://cdn.example/hero.mp4#t=1', { seq: 0 }), cand('https://cdn.example/real.mp4', { seq: 1 })], new Set(['https://cdn.example/hero.mp4']));
  assert.deepEqual(kept.map(item => item.url), ['https://cdn.example/real.mp4']);
});

test('extractFromHtml marks og:video and VideoObject contentUrl as declared, but not plain video tags', () => {
  const html = `<meta property="og:video" content="https://cdn.example/og.mp4"><script type="application/ld+json">{"@type":"VideoObject","contentUrl":"https://cdn.example/ld.mp4"}</script><video src="https://cdn.example/tag.mp4"></video>`;
  const found = extractFromHtml(html, 'https://site.example/p');
  const byUrl = Object.fromEntries(found.map(item => [item.url, Boolean(item.declared)]));
  assert.deepEqual(byUrl, { 'https://cdn.example/og.mp4': true, 'https://cdn.example/ld.mp4': true, 'https://cdn.example/tag.mp4': false });
});

test('hostile 3 MB pages are read in linear time', () => {
  const MB3 = 3_000_000;
  const cases: Record<string, string> = {
    attributeNameRun: `<meta ${'a'.repeat(MB3)}.b="">`,
    manyMetaNoClose: '<meta '.repeat(MB3 / 6),
    manyScriptStarts: `<script type="application/ld+json">${'<script '.repeat(MB3 / 8)}`,
    manyScriptTagsNoClose: '<script type="application/ld+json"'.repeat(MB3 / 34),
    angleBrackets: '<'.repeat(MB3) + '>',
    spacesInTag: `<iframe ${'a '.repeat(MB3 / 2)}`,
    ampersands: `<meta content="${'&a'.repeat(MB3 / 4)}">`
  };
  for (const [name, html] of Object.entries(cases)) {
    const started = Date.now();
    extractFromHtml(html, 'https://site.example/p');
    assert.ok(Date.now() - started < 1500, `${name} took ${Date.now() - started}ms`);
  }
});

test('markup still parses after the linear rewrite: quoted, single-quoted, unquoted, mixed case, several scripts', () => {
  const html = `<SCRIPT>var a = "<script>";</SCRIPT><script type='application/ld+json'>{"@type":["VideoObject"],"contentUrl":"/v/a.mp4"}</script>
    <IFRAME SRC=https://player.vimeo.com/video/123456></IFRAME><video><source src='/v/b.webm'></video>`;
  const found = extractFromHtml(html, 'https://site.example/page');
  assert.deepEqual(found.map(item => item.url).sort(), ['https://player.vimeo.com/video/123456', 'https://site.example/v/a.mp4', 'https://site.example/v/b.webm']);
});

test('a film whose address only sounds like an advert is kept, below every other find, and the extension agrees', async () => {
  // @ts-expect-error plain JS shared with the extension, no typings
  await import('../extension/lib/detect.js');
  const D = (globalThis as any).MKDetect;
  assert.deepEqual([...D.AD_HOSTS].sort(), [...AD_HOSTS].sort());
  const doubtful = ['https://cdn.test/films/vast-desert.mp4', 'https://cdn.test/ad-hoc-lecture-trailer.m3u8', 'https://cdn.test/v/post_ad.mp4'];
  const adverts = ['https://cdn.test/ads/spot.mp4', 'https://cdn.test/vast/creative.mp4', 'https://cdn.test/x/preroll-1.mp4', 'https://pubads.g.doubleclick.net/ad-hoc-lecture.m3u8', 'https://cdn.test/dclk_video_ads/a.mp4', 'https://gcdn.2mdn.net/videoplayback/id/c6/file/file.mp4', 'https://cdn.test/x/web_video_ads/file.mp4'];
  for (const url of [...doubtful, ...adverts, 'https://cdn.test/plain.mp4']) {
    assert.equal(isDoubtful(url), doubtful.includes(url), url);
    assert.equal(D.isDoubtful(url), isDoubtful(url), url);
    assert.equal(classifyResponse({ url, type: 'media', mime: 'video/mp4', bytes: 9e6 }) === null, adverts.includes(url), url);
    assert.equal(D.classifyRequest({ url, type: 'media', mime: 'video/mp4', bytes: 9e6 }) === null, adverts.includes(url), url);
  }
  const ranked = rankCandidates([...doubtful, 'https://cdn.test/plain.mp4'].map((url, seq) => ({ url, referer: 'https://page.test/', kind: 'media' as const, seq })));
  assert.equal(ranked[0].url, 'https://cdn.test/plain.mp4');
  assert.equal(ranked.length, 4);
});
