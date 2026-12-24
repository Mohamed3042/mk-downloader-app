import test from 'node:test';
import assert from 'node:assert/strict';

// @ts-expect-error plain JS shared with the extension, no typings
await import('../extension/lib/detect.js');
const D = (globalThis as any).MKDetect;
const MB = 1024 * 1024;

test('pageRule covers Dailymotion watch and embed pages but not its home page', () => {
  assert.equal(D.pageRule('https://www.dailymotion.com/video/x1abcde').kind, 'watch');
  assert.equal(D.pageRule('https://www.dailymotion.com/embed/video/x1abcde').kind, 'embed');
  assert.equal(D.pageRule('https://dai.ly/x1abcde').kind, 'watch');
  assert.equal(D.pageRule('https://www.dailymotion.com/'), null);
});

test('classifyRequest finds manifests by extension or mime', () => {
  assert.equal(D.classifyRequest({ url: 'https://usher.ttvnw.net/api/channel/hls/somechannel.m3u8?sig=a&token=b', type: 'xmlhttprequest', mime: 'application/vnd.apple.mpegurl' }), 'hls');
  assert.equal(D.classifyRequest({ url: 'https://cdn.example.com/live/master.m3u8', type: 'xmlhttprequest', mime: 'text/plain' }), 'hls');
  assert.equal(D.classifyRequest({ url: 'https://cdn.example.com/stream?id=9', type: 'xmlhttprequest', mime: 'application/x-mpegURL; charset=utf-8' }), 'hls');
  assert.equal(D.classifyRequest({ url: 'https://v.redd.it/abc123/DASHPlaylist.mpd?a=1', type: 'xmlhttprequest', mime: 'application/dash+xml' }), 'dash');
  assert.equal(D.classifyRequest({ url: 'https://cdn.example.com/manifest', type: 'xmlhttprequest', mime: 'application/dash+xml' }), 'dash');
});

test('classifyRequest finds real files and applies the 1 MB floor', () => {
  assert.equal(D.classifyRequest({ url: 'https://cdn.example.com/uploads/talk.mp4', type: 'media', mime: 'video/mp4', bytes: 40 * MB }), 'file');
  assert.equal(D.classifyRequest({ url: 'https://cdn.example.com/episode.mp3?x=1', type: 'media', mime: 'audio/mpeg', bytes: 8 * MB }), 'file');
  assert.equal(D.classifyRequest({ url: 'https://cdn.example.com/get?id=1', type: 'xmlhttprequest', mime: 'video/webm', bytes: 3 * MB }), 'file');
  assert.equal(D.classifyRequest({ url: 'https://cdn.example.com/tiny.mp4', type: 'media', mime: 'video/mp4', bytes: 500_000 }), null);
  assert.equal(D.classifyRequest({ url: 'https://cdn.example.com/talk.mp4', type: 'media', mime: 'video/mp4' }), 'file', 'unknown size in a media element');
  assert.equal(D.classifyRequest({ url: 'https://cdn.example.com/talk.mp4', type: 'xmlhttprequest', mime: 'video/mp4' }), null, 'unknown size from a script');
});

test('classifyRequest skips segments', () => {
  const big = 9 * MB;
  for (const request of [
    { url: 'https://video-edge.ttvnw.net/v1/segment/CqAB.ts', mime: 'video/mp2t', bytes: big },
    { url: 'https://cdn.example.com/hls/1080/index42.ts?x=1', mime: 'application/octet-stream', bytes: big },
    { url: 'https://cdn.example.com/dash/seg-33.m4s', mime: 'video/iso.segment', bytes: big },
    { url: 'https://cdn.example.com/dash/chunk-stream0-00012.m4s', mime: 'video/mp4', bytes: big },
    { url: 'https://rr3---sn-abc.googlevideo.com/videoplayback?expire=1&itag=137&range=0-99', mime: 'video/mp4', bytes: big },
    { url: 'https://cdn.example.com/dash/init-stream0.mp4', mime: 'video/mp4', bytes: big },
    { url: 'https://cdn.example.com/hls/segment_12.mp4', mime: 'video/mp4', bytes: big },
    { url: 'https://cdn.example.com/x', mime: 'video/MP2T', bytes: big }
  ]) assert.equal(D.classifyRequest({ type: 'xmlhttprequest', ...request }), null, request.url);
});

test('classifyRequest skips ads but not words that contain "ad"', () => {
  for (const url of [
    'https://pubads.g.doubleclick.net/gampad/ads?iu=/1/video&output=vast',
    'https://imasdk.googleapis.com/js/core/bridge.mp4',
    'https://cdn.example.com/ads/preroll-30s.mp4',
    'https://cdn.example.com/vast/creative.m3u8',
    'https://demdex.fwmrm.net/ad/g/1.m3u8',
    'https://example.com/preroll/spot.mp4'
  ]) assert.equal(D.classifyRequest({ url, type: 'media', mime: 'video/mp4', bytes: 9 * MB }), null, url);
  for (const url of ['https://cdn.example.com/uploads/talk.mp4', 'https://cdn.example.com/downloads/road-trip.mp4', 'https://cdn.example.com/broadcast/ep1.mp4']) {
    assert.equal(D.classifyRequest({ url, type: 'media', mime: 'video/mp4', bytes: 9 * MB }), 'file', url);
  }
});

test('classifyRequest refuses things that only look like media', () => {
  assert.equal(D.classifyRequest({ url: 'https://example.com/missing.mp4', type: 'media', mime: 'text/html', bytes: 9 * MB }), null);
  assert.equal(D.classifyRequest({ url: 'https://example.com/poster.jpg', type: 'image', mime: 'image/jpeg', bytes: 9 * MB }), null);
  assert.equal(D.classifyRequest({ url: 'https://example.com/app.js', type: 'script', mime: 'text/javascript', bytes: 9 * MB }), null);
  assert.equal(D.classifyRequest({ url: 'https://example.com/data', type: 'xmlhttprequest', mime: 'application/json', bytes: 9 * MB }), null);
  assert.equal(D.classifyRequest({ url: 'blob:https://example.com/1234', type: 'media', mime: 'video/mp4', bytes: 9 * MB }), null);
  assert.equal(D.classifyRequest({ url: 'not a url', type: 'media' }), null);
});

test('responseBytes prefers the Content-Range total', () => {
  assert.equal(D.responseBytes([{ name: 'Content-Length', value: '2' }, { name: 'Content-Range', value: 'bytes 0-1/73400320' }]), 73400320);
  assert.equal(D.responseBytes([{ name: 'content-length', value: '5242880' }]), 5242880);
  assert.equal(D.responseBytes([{ name: 'Content-Range', value: 'bytes 0-1/*' }, { name: 'Content-Length', value: '2' }]), 2);
  assert.equal(D.responseBytes([]), null);
  assert.equal(D.responseMime([{ name: 'Content-Type', value: 'Video/MP4; codecs=avc1' }]), 'video/mp4');
});

test('pageRule accepts the real URL shapes of each site', () => {
  const cases: [string, string, string, boolean?][] = [
    ['https://www.youtube.com/watch?v=a1b2C3d4E5F&list=PL1&index=2', 'YouTube', 'watch'],
    ['https://m.youtube.com/watch?v=a1b2C3d4E5F', 'YouTube', 'watch'],
    ['https://music.youtube.com/watch?v=a1b2C3d4E5F', 'YouTube', 'watch'],
    ['https://youtu.be/a1b2C3d4E5F?si=abc', 'YouTube', 'watch'],
    ['https://www.youtube.com/shorts/abcDEF12345', 'YouTube', 'short'],
    ['https://www.youtube.com/live/abcDEF12345', 'YouTube', 'live'],
    ['https://www.youtube.com/embed/a1b2C3d4E5F', 'YouTube', 'embed'],
    ['https://www.youtube-nocookie.com/embed/a1b2C3d4E5F', 'YouTube', 'embed'],
    ['https://www.youtube.com/@somechannel/live', 'YouTube', 'channel', true],
    ['https://www.twitch.tv/somechannel', 'Twitch', 'channel', true],
    ['https://www.twitch.tv/videos/2345678901', 'Twitch', 'vod'],
    ['https://www.twitch.tv/somechannel/clip/FunnyClip-abc123', 'Twitch', 'clip'],
    ['https://clips.twitch.tv/FunnyClip-abc123', 'Twitch', 'clip'],
    ['https://player.twitch.tv/?channel=somechannel&parent=example.com', 'Twitch', 'embed', true],
    ['https://www.tiktok.com/@someone/video/7234567890123456789', 'TikTok', 'watch'],
    ['https://vm.tiktok.com/ZMabc123/', 'TikTok', 'short'],
    ['https://www.tiktok.com/embed/v2/7234567890123456789', 'TikTok', 'embed'],
    ['https://x.com/someone/status/1876543210987654321', 'X', 'post', true],
    ['https://twitter.com/someone/status/1876543210987654321/video/1', 'X', 'post', true],
    ['https://x.com/i/broadcasts/1AbCdEfGhIjKl', 'X', 'live'],
    ['https://www.instagram.com/reel/C8abcDEFghi/', 'Instagram', 'short'],
    ['https://www.instagram.com/someone/reel/C8abcDEFghi/', 'Instagram', 'short'],
    ['https://www.instagram.com/p/C8abcDEFghi/', 'Instagram', 'post', true],
    ['https://www.facebook.com/watch/?v=1234567890', 'Facebook', 'watch'],
    ['https://www.facebook.com/someone/videos/1234567890/', 'Facebook', 'watch'],
    ['https://www.facebook.com/reel/1234567890', 'Facebook', 'short'],
    ['https://www.facebook.com/share/v/1AbCdEf/', 'Facebook', 'watch'],
    ['https://fb.watch/abcDEF/', 'Facebook', 'short'],
    ['https://www.facebook.com/someone/posts/pfbid02abc', 'Facebook', 'post', true],
    ['https://www.reddit.com/r/videos/comments/1abcde/some_title/', 'Reddit', 'post', true],
    ['https://old.reddit.com/r/videos/comments/1abcde/some_title/', 'Reddit', 'post', true],
    ['https://v.redd.it/abc123def', 'Reddit', 'watch'],
    ['https://vimeo.com/123456789', 'Vimeo', 'watch'],
    ['https://vimeo.com/channels/staffpicks/123456789', 'Vimeo', 'watch'],
    ['https://player.vimeo.com/video/123456789?h=abc', 'Vimeo', 'embed']
  ];
  for (const [url, site, kind, needsMedia] of cases) {
    const rule = D.pageRule(url);
    assert.ok(rule, url);
    assert.equal(rule.site, site, url);
    assert.equal(rule.kind, kind, url);
    assert.equal(Boolean(rule.needsMedia), Boolean(needsMedia), `${url} needsMedia`);
  }
});

test('pageRule refuses browsing pages on managed hosts', () => {
  for (const url of [
    'https://www.youtube.com/', 'https://www.youtube.com/feed/subscriptions', 'https://www.youtube.com/results?search_query=cats',
    'https://www.youtube.com/@somechannel', 'https://www.youtube.com/@somechannel/videos', 'https://www.youtube.com/watch',
    'https://www.youtube.com/embed/videoseries?list=PL1', 'https://www.youtube.com/embed/a1b2C3d4E5F?controls=0&loop=1&mute=1&autoplay=1',
    'https://www.twitch.tv/', 'https://www.twitch.tv/directory', 'https://www.twitch.tv/directory/category/chess', 'https://www.twitch.tv/settings',
    'https://www.twitch.tv/somechannel/about', 'https://www.tiktok.com/', 'https://www.tiktok.com/foryou', 'https://www.tiktok.com/@someone',
    'https://x.com/home', 'https://x.com/someone', 'https://www.instagram.com/', 'https://www.instagram.com/someone/', 'https://www.instagram.com/explore/',
    'https://www.facebook.com/', 'https://www.facebook.com/watch/', 'https://www.facebook.com/someone', 'https://www.reddit.com/', 'https://www.reddit.com/r/videos/',
    'https://vimeo.com/', 'https://vimeo.com/watch', 'https://player.vimeo.com/video/123456789?background=1'
  ]) assert.equal(D.pageRule(url), null, url);
});

test('pageRule ignores hosts that only resemble managed ones, and canonicalises YouTube', () => {
  assert.equal(D.pageRule('https://notyoutube.com/watch?v=a1b2C3d4E5F'), null);
  assert.equal(D.managedSite('https://notyoutube.com/'), null);
  assert.equal(D.managedSite('https://www.example.com/x.com/watch'), null);
  assert.equal(D.pageRule('https://www.youtube.com/watch?v=a1b2C3d4E5F&list=PL1&t=40').canonical, 'https://www.youtube.com/watch?v=a1b2C3d4E5F');
  assert.equal(D.pageRule('https://youtu.be/a1b2C3d4E5F').thumbnail, 'https://i.ytimg.com/vi/a1b2C3d4E5F/hqdefault.jpg');
});

const player = { tag: 'video', visible: true, hasSource: true, width: 640, height: 360, readyState: 4, videoWidth: 1280, duration: 120, muted: false, volume: 1, loop: false, controls: true };

test('elements: a real player qualifies, decoration and specks do not', () => {
  assert.equal(D.qualifiesElement(player), true);
  assert.equal(D.qualifiesElement({ ...player, muted: true, loop: true, controls: false }), false, 'background loop');
  assert.equal(D.qualifiesElement({ ...player, volume: 0, loop: true, controls: false }), false, 'silent loop');
  assert.equal(D.qualifiesElement({ ...player, muted: true, loop: true, controls: true }), true, 'a loop with controls');
  assert.equal(D.qualifiesElement({ ...player, controls: false }), true, 'custom player UI');
  assert.equal(D.qualifiesElement({ ...player, width: 199 }), false);
  assert.equal(D.qualifiesElement({ ...player, height: 80 }), false);
  assert.equal(D.qualifiesElement({ ...player, visible: false }), false);
  assert.equal(D.qualifiesElement({ ...player, hasSource: false }), false);
  assert.equal(D.qualifiesElement({ ...player, duration: 1.2 }), false, 'a blip');
  assert.equal(D.qualifiesElement({ ...player, duration: Infinity }), true, 'live');
  assert.equal(D.qualifiesElement({ ...player, readyState: 0, duration: NaN, videoWidth: 0 }), true, 'not loaded yet');
  assert.equal(D.qualifiesElement({ ...player, tag: 'audio', height: 54, videoWidth: 0 }), true, 'audio player');
});

const decorative = { src: 'https://site.test/hero.webm', decorative: true, large: true, qualifies: false };

test('decide: hover previews on managed hosts never raise the bubble', () => {
  const stream = { url: 'https://cdn.ttvnw.net/preview.m3u8', kind: 'hls' };
  const preview = { src: 'blob:x', large: true, qualifies: true };
  assert.equal(D.decide({ url: 'https://www.youtube.com/', elements: [preview] }).show, false);
  assert.equal(D.decide({ url: 'https://www.twitch.tv/directory', elements: [preview], streams: [stream] }).show, false);
  assert.equal(D.decide({ url: 'https://www.youtube.com/watch?v=a1b2C3d4E5F' }).show, true);
});

test('decide: needsMedia pages wait for a player, and a looping post still counts', () => {
  assert.equal(D.decide({ url: 'https://x.com/a/status/123' }).show, false, 'text post');
  assert.equal(D.decide({ url: 'https://www.twitch.tv/somechannel' }).show, false, 'offline channel');
  assert.equal(D.decide({ url: 'https://x.com/a/status/123', elements: [decorative] }).show, true, 'gif post');
  assert.equal(D.decide({ url: 'https://www.twitch.tv/somechannel', streams: [{ url: 'https://u.ttvnw.net/a.m3u8', kind: 'hls' }] }).show, true);
});

test('decide: unknown hosts need a stream, element or embed, and decoration is ignored', () => {
  const url = 'https://site.test/';
  assert.equal(D.decide({ url }).show, false);
  assert.equal(D.decide({ url, streams: [{ url: 'https://site.test/a.m3u8', kind: 'hls' }] }).show, true);
  assert.equal(D.decide({ url, elements: [{ src: 'https://site.test/a.mp4', large: true, qualifies: true }] }).show, true);
  assert.equal(D.decide({ url, embeds: [{ url: 'https://www.youtube.com/embed/a1b2C3d4E5F' }] }).show, true);
  assert.equal(D.decide({ url, elements: [decorative], streams: [{ url: decorative.src, kind: 'file' }] }).show, false, 'hero file');
  assert.equal(D.decide({ url, elements: [{ ...decorative, src: 'blob:y' }], streams: [{ url: 'https://site.test/h.m3u8', kind: 'hls' }] }).show, false, 'hero HLS');
  const both = D.decide({ url, elements: [decorative, { src: 'https://site.test/a.mp4', large: true, qualifies: true }], streams: [{ url: decorative.src, kind: 'file' }, { url: 'https://site.test/a.mp4', kind: 'file' }] });
  assert.equal(both.show, true);
  assert.equal(both.count, 1, 'hero is not counted');
});

test('decide: DRM shows the protected state only for media that is really on screen', () => {
  assert.equal(D.decide({ url: 'https://site.test/', elements: [{ src: 'blob:z', large: true, qualifies: true, protected: true }] }).protected, true);
  assert.equal(D.decide({ url: 'https://site.test/', elements: [{ src: 'blob:z', large: false, protected: true }] }).show, false);
  assert.equal(D.decide({ url: 'https://www.youtube.com/', elements: [{ src: 'blob:z', large: true, protected: true }] }).show, false);
});

test('pageKey: same video stays the same page, a new one does not', () => {
  const a = 'https://www.youtube.com/watch?v=aaaaaaaaaaa';
  assert.equal(D.pageKey(`${a}&t=30s`), D.pageKey(a));
  assert.equal(D.pageKey(`${a}#comments`), D.pageKey(a));
  assert.notEqual(D.pageKey('https://www.youtube.com/watch?v=bbbbbbbbbbb'), D.pageKey(a));
  assert.notEqual(D.pageKey('https://site.test/#/video/1'), D.pageKey('https://site.test/#/video/2'));
  assert.equal(D.pageKey('https://site.test/v?utm_source=x&id=1'), 'https://site.test/v?id=1');
});

test('downloadTarget works before inspect answers', () => {
  assert.equal(D.downloadTarget({ pageUrl: 'https://www.youtube.com/watch?v=a1b2C3d4E5F&list=PL1' }).url, 'https://www.youtube.com/watch?v=a1b2C3d4E5F');
  const streams = [{ url: 'https://c.test/big.mp4', kind: 'file', bytes: 9e7 }, { url: 'https://c.test/master.m3u8', kind: 'hls', referer: 'https://site.test/r' }, { url: 'https://c.test/720.m3u8', kind: 'hls' }];
  assert.deepEqual(D.downloadTarget({ pageUrl: 'https://site.test/', streams }), { url: 'https://c.test/master.m3u8' });
  assert.equal(D.downloadTarget({ pageUrl: 'https://site.test/' }).url, 'https://site.test/');
  assert.equal(D.rankStreams([{ url: 'a', kind: 'file', bytes: 1 }, { url: 'b', kind: 'file', bytes: 9 }])[0].url, 'b');
});

test('small helpers', () => {
  assert.equal(D.pickHeight(1080, [2160, 1080, 720]), 1080);
  assert.equal(D.pickHeight(1080, [2160, 720, 360]), 720);
  assert.equal(D.pickHeight(1080, [2160, 1440]), 1440, 'nothing at or under: take the smallest');
  assert.equal(D.pickHeight(1080, []), 1080);
  assert.equal(D.compareVersions('2.1.10', '2.1.9'), 1);
  assert.equal(D.compareVersions('2.1', '2.1.0'), 0);
  assert.equal(D.formatBytes(412_000_000), '412 MB');
  assert.equal(D.formatBytes(1_200_000_000), '1.2 GB');
  assert.equal(D.formatBytes(0), '');
  assert.equal(D.formatClock(65), '1:05');
  assert.equal(D.formatClock(3725), '1:02:05');
  assert.equal(D.cleanTitle('(3) My video - YouTube', 'YouTube'), 'My video');
  assert.equal(D.siteName('https://www.example.org/a'), 'example.org');
});

test('netscapeCookies matches the lease file format and drops unsafe values', () => {
  const text = D.netscapeCookies([
    { domain: '.example.com', name: 'a', value: '1', path: '/', secure: true, expirationDate: 1900000000.5 },
    { domain: 'www.example.com', hostOnly: true, name: 'b', value: '2', path: '/x', secure: false },
    { domain: '.example.com', name: 'bad', value: 'x\ny', path: '/' }
  ]);
  assert.equal(text, '# Netscape HTTP Cookie File\n.example.com\tTRUE\t/\tTRUE\t1900000001\ta\t1\nwww.example.com\tFALSE\t/x\tFALSE\t0\tb\t2\n');
});
test('pageKey: for path-identity sites the query is dropped, elsewhere it stays', () => {
  assert.equal(D.pageKey('https://www.twitch.tv/streamer/clip/AbCd?range=7d'), D.pageKey('https://www.twitch.tv/streamer/clip/AbCd'));
  for (const url of ['https://www.tiktok.com/@a/video/1', 'https://x.com/a/status/1', 'https://www.instagram.com/reel/abc/', 'https://www.reddit.com/r/a/comments/1/t/', 'https://vimeo.com/123', 'https://www.dailymotion.com/video/x1'])
    assert.equal(D.pageKey(`${url}?foo=1&bar=2`), D.pageKey(url), url);
  assert.notEqual(D.pageKey('https://www.youtube.com/watch?v=aaaaaaaaaaa'), D.pageKey('https://www.youtube.com/watch?v=bbbbbbbbbbb'));
  assert.notEqual(D.pageKey('https://www.facebook.com/watch/?v=1'), D.pageKey('https://www.facebook.com/watch/?v=2'));
  assert.notEqual(D.pageKey('https://site.test/v?id=1'), D.pageKey('https://site.test/v?id=2'));
});

const IMA_AD = 'https://redirector.gvt1.com/videoplayback/id/0123456789abcdef/itag/18/source/dclk_video_ads/requiressl/yes/xpc/x/acao/yes/ctier/L/ip/0.0.0.0/ipbits/0/expire/1/file/file.mp4';

test('the Google IMA preroll ad is an ad, real uploads and downloads are not', () => {
  assert.equal(D.isAdUrl(IMA_AD), true);
  assert.equal(D.isAdUrl('https://redirector.gvt1.com/videoplayback/id/1/itag/18/file/file.mp4'), true, 'gvt1.com host');
  assert.equal(D.isAdUrl('https://imasdk.googleapis.com/js/sdkloader/ima3.js'), true);
  assert.equal(D.isAdUrl('https://cdn.example.com/media/source/dclk_video_ads/x.mp4'), true);
  assert.equal(D.isAdUrl('https://cdn.example.com/ads/spot.mp4'), true);
  for (const url of ['https://cdn.example.com/uploads/talk.mp4', 'https://cdn.example.com/downloads/road-trip.mp4',
    'https://cdn.example.com/uploads/loads/roads.mp4', 'https://vod.example.net/news/clip_1080p.mp4', 'https://cdn.example.com/headsup/readme.mp4']) {
    assert.equal(D.isAdUrl(url), false, url);
  }
  assert.equal(D.classifyRequest({ url: IMA_AD, type: 'media', mime: 'video/mp4', bytes: 9 * MB }), null);
});

test('a <video> playing an ad is never offered as the page video', () => {
  const player = { tag: 'video', width: 640, height: 360, visible: true, hasSource: true, readyState: 4, videoWidth: 640, duration: 30, muted: false, volume: 1, loop: false, controls: false };
  assert.equal(D.qualifiesElement({ ...player, src: 'https://cdn.example.com/media/clip.mp4' }), true);
  assert.equal(D.qualifiesElement({ ...player, src: IMA_AD }), false);
});

test('real files with "ad" or "vast" in the name stay offered; ad markers on an element src are still dropped', () => {
  const player = { tag: 'video', width: 640, height: 360, visible: true, hasSource: true, readyState: 4, videoWidth: 640, duration: 30, muted: false, volume: 1, loop: false, controls: false };
  for (const name of ['ad-hoc-lecture-official-trailer.mp4', 'pompeii-79-ad-eruption.mp4', 'budget-speech_AD.mp4', 'vast-desert-timelapse-4k.mp4', 'episode-123-ad-free.mp3']) {
    const src = `https://cdn.example.com/media/${name}`;
    assert.equal(D.isAdMedia(src), false, name);
    assert.equal(D.qualifiesElement({ ...player, src }), true, name);
  }
  for (const src of [IMA_AD, 'https://cdn.example.com/ads/spot.mp4', 'https://cdn.example.com/x/preroll_30s.mp4', 'https://cdn.example.com/vpaid/a.mp4']) {
    assert.equal(D.isAdMedia(src), true, src);
  }
});

test('blob: and other non-http sources are never judged by the page host', () => {
  for (const src of ['blob:https://www.ad.nl/6b1c0f2e-1111-2222-3333-444455556666', 'blob:https://vast.com/abc', 'blob:https://rtva.ad/abc']) {
    assert.equal(D.isAdUrl(src), false, src);
    assert.equal(D.isAdMedia(src), false, src);
  }
});

// ---- what the page's own player reads, and which of several films is meant
test('only a film that plays longer than an advert outlasts an advert\'s address, and never on an advert server', () => {
  const film = (src: string, duration: number) => D.isAdElement({ src, duration });
  assert.equal(film('https://cars.test/ads/42/tour.mp4', 75), false, 'a listing under /ads/');
  assert.equal(film('https://cars.test/ads/42/tour.mp4', 30), true);
  assert.equal(film('https://x.doubleclick.net/ads/long.mp4', 600), true);
  assert.equal(film('https://cars.test/tour.mp4', 5), false);
});

test('a list tells whether it plays longer than an advert', () => {
  const hls = (parts: number, end = true, more = '') => `#EXTM3U\n${more}${'#EXTINF:10.0,\na.ts\n'.repeat(parts)}${end ? '#EXT-X-ENDLIST\n' : ''}`;
  assert.equal(D.outlastsAdverts('hls', hls(3)), false);
  assert.equal(D.outlastsAdverts('hls', hls(9)), true);
  assert.equal(D.outlastsAdverts('hls', hls(2, false)), true, 'a live list');
  assert.equal(D.outlastsAdverts('hls', hls(2, false, '#EXT-X-PLAYLIST-TYPE:VOD\n')), false, 'an advert that forgot its end mark');
  assert.equal(D.outlastsAdverts('hls', '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\na.m3u8\n'), null, 'only the lists it names can tell');
  assert.equal(D.outlastsAdverts('dash', '<MPD mediaPresentationDuration="PT0H1M5.5S">'), true);
  assert.equal(D.outlastsAdverts('dash', '<MPD mediaPresentationDuration="PT15S">'), false);
  assert.equal(D.outlastsAdverts('dash', '<MPD type="dynamic">'), true);
});

test('what the page says about a stream is taken apart and checked', () => {
  const ok = { url: 'https://cdn.test/x', kind: 'hls', list: 'a-1', referer: 'https://page.test/' };
  assert.deepEqual({ ...D.heardStream(ok) }, { url: ok.url, kind: 'hls', was: undefined, list: 'a-1', referer: ok.referer, bytes: undefined, track: undefined, fed: undefined });
  assert.equal(D.heardStream({ ...ok, sent: { authorization: 'x' }, frame: 9, origin: 'https://bank.test' }).sent, undefined, 'a page cannot add headers');
  for (const bad of [null, 'x', { ...ok, url: 'file:///etc/passwd' }, { ...ok, url: 'javascript:1' }, { ...ok, url: 5 }, { ...ok, url: `https://a.test/${'x'.repeat(9000)}` }, { ...ok, kind: 'page' }, { url: 'blob:https://a.test/1', kind: 'file' }, { ...ok, url: 'https://x.doubleclick.net/a' }, { url: 'https://x.doubleclick.net/a', kind: 'hls', film: true }]) assert.equal(D.heardStream(bad), null, JSON.stringify(bad)?.slice(0, 80));
  assert.ok(D.heardStream({ ...ok, url: 'https://x.doubleclick.net/ondemand/film', film: true }), 'a film served with its adverts');
  assert.ok(D.heardStream({ ...ok, url: 'blob:https://a.test/1' }));
});

test('of a request only the page\'s own pass is noted, never a cookie or the browser\'s own headers', () => {
  const headers = Object.entries({ Referer: 'https://p.test/', Origin: 'https://p.test', Cookie: 'a=b', Authorization: 'Bearer x', 'X-Play-Token': 'y', 'X-Client-Data': 'z', 'X-Forwarded-For': '1.1.1.1', 'User-Agent': 'u', Range: 'bytes=0-' }).map(([name, value]) => ({ name, value }));
  assert.deepEqual(D.requestHeaders(headers), { referer: 'https://p.test/', origin: 'https://p.test', sent: { authorization: 'Bearer x', 'x-play-token': 'y' } });
  assert.equal(D.requestHeaders([{ name: 'Cookie', value: 'a=b' }]), null);
});

test('a small clip by its name is a hint, a part or a script is not', () => {
  const small = (extra: any) => D.isSmallFile({ url: 'https://cdn.test/clip.mp4', type: 'media', mime: 'video/mp4', bytes: 300_000, ...extra });
  assert.equal(small({}), true);
  assert.equal(small({ bytes: 20_000 }), false);
  assert.equal(small({ bytes: 2 * MB }), false, 'big enough to count by itself');
  assert.equal(small({ url: 'https://cdn.test/seg-1.mp4' }), false);
  assert.equal(small({ url: 'https://cdn.test/ads/clip.mp4' }), false);
  assert.equal(small({ mime: 'image/png' }), false);
  assert.equal(D.isUnnamedText({ url: 'https://cdn.test/api/play', mime: 'text/plain', bytes: 900 }), true);
  assert.equal(D.isUnnamedText({ url: 'https://cdn.test/app.js', mime: 'text/plain', bytes: 900 }), false);
  assert.equal(D.isUnnamedText({ url: 'https://cdn.test/api/play', mime: 'application/json', bytes: 900 }), false);
});

test('the player the person is watching comes first', () => {
  const player = (src: string, extra: any = {}) => ({ src: `https://cdn.test/${src}`, large: true, qualifies: true, w: 640, h: 360, len: 60, seen: true, started: true, playing: false, ...extra });
  const order = (...players: any[]) => D.rankPlayers(players).map((item: any) => item.src.split('/').pop());
  assert.deepEqual(order(player('rest'), player('playing', { playing: true })), ['playing', 'rest']);
  assert.deepEqual(order(player('above', { playing: true, seen: false }), player('here', { playing: true })), ['here', 'above']);
  assert.deepEqual(order(player('silent', { playing: true, quiet: true }), player('loud', { playing: true })), ['loud', 'silent']);
  assert.deepEqual(order(player('hero', { decorative: true, playing: true, w: 1900, h: 900 }), player('film')), ['film']);
  assert.equal(D.rankPlayers(Array.from({ length: 30 }, (_, index) => player(String(index)))).length, 8);
});

test('a sound or film that plays outside the page counts, a click or a loop does not', () => {
  const loose = (extra: any) => D.qualifiesLoose({ tag: 'audio', src: 'https://cdn.test/a', duration: 200, ...extra });
  assert.equal(loose({}), true);
  for (const extra of [{ duration: 2 }, { loop: true }, { muted: true }, { duration: NaN }, { src: 'https://cdn.test/ads/a.mp3', duration: 20 }]) assert.equal(loose(extra), false, JSON.stringify(extra));
  assert.equal(loose({ tag: 'video', duration: 8 }), true);
});

test('a picture file and its sound file count as one film', () => {
  const file = (url: string, track?: string) => ({ url: `https://cdn.test/${url}`, kind: 'file', track, bytes: 9 * MB });
  assert.equal(D.decide({ url: 'https://page.test/', streams: [file('v', 'video/mp4'), file('a', 'audio/mp4')] }).count, 1);
  assert.equal(D.decide({ url: 'https://page.test/', streams: [file('v1', 'video/mp4'), file('v2', 'video/mp4')] }).count, 2);
  assert.equal(D.decide({ url: 'https://page.test/', streams: [{ ...file('ad-hoc-lecture.mp4'), doubt: true }] }).show, true, 'alone on the page, a doubtful name is the film');
  assert.equal(D.rankStreams([{ ...file('ad-hoc-lecture.mp4'), doubt: true, bytes: 90 * MB }, file('film.mp4')])[0].url, 'https://cdn.test/film.mp4');
});

test('a live list is one entry however often and under whatever address it is read', () => {
  const live = (n: number) => `#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:${n}\n#EXTINF:4,\n${n}.ts\n`;
  assert.equal(D.listKey('https://cdn.test/s/abcdefghijklmnopqrstuvwx1/live?token=1', live(1)), D.listKey('https://cdn.test/s/zyxwvutsrqponmlkjihgfedc2/live?token=2', live(2)));
  const next = (address: string, ...parts: number[]) => ({ url: `https://cdn.test/${address}`, text: `#EXTM3U\n${parts.map(part => `#EXTINF:4,\n${part}.ts\n`).join('')}` });
  assert.equal(D.sameChannel(next('live?t=1&x=8f14e45fceea167a5a36', 1, 2), next('live?t=2&x=c9f0f895fb98ab9159f5', 2, 3)), true, 'values that may be a pass, and a part in common');
  assert.equal(D.sameChannel(next('live?t=1', 1, 2), next('live?t=2', 7, 8)), false, 'nothing in common');
  assert.equal(D.sameChannel(next('live?n=1', 1, 2), next('live?n=2', 1, 2)), false, 'two channels whose parts are numbered alike');
  assert.notEqual(D.listKey('https://cdn.test/one/live', live(1)), D.listKey('https://cdn.test/two/live', live(1)));
  assert.notEqual(D.listKey('https://cdn.test/channel?n=1', live(1)), D.listKey('https://cdn.test/channel?n=2', live(1)), 'two channels');
  const master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n720.m3u8\n', whole = master.replace('720', 'https://cdn.test/a/720');
  for (const [a, b] of [['show?v=main', 'show?v=second'], ['0c6dd0a2-6c61-4c1a-9d5e-1f2f3a4b5c6d/m', '7b1ee0a2-6c61-4c1a-9d5e-1f2f3a4b5c6d/m'], ['aGVsbG8gd29ybGQgMTIzNDU2Nzg/m', 'c2Vjb25kIGZpbG0gMTIzNDU2Nzg/m']]) assert.notEqual(D.listKey(`https://cdn.test/${a}`, master), D.listKey(`https://cdn.test/${b}`, master), 'the same words under two addresses are two films when the words only point beside the list');
  assert.equal(D.listKey('https://cdn.test/show?v=main&token=a', master), D.listKey('https://cdn.test/show?v=main&token=b', master));
  assert.equal(D.listKey('https://cdn.test/aGVsbG8gd29ybGQgMTIzNDU2Nzg/m', whole), D.listKey('https://cdn.test/c2Vjb25kIGZpbG0gMTIzNDU2Nzg/m', whole));
  const film = (name: string) => `#EXTM3U\n#EXTINF:4,\n${name}.ts\n#EXT-X-ENDLIST\n`;
  assert.notEqual(D.listKey('blob:https://a.test/1', film('a')), D.listKey('blob:https://a.test/2', film('b')));
  assert.equal(D.listKey('blob:https://a.test/1', film('a')), D.listKey('blob:https://a.test/2', film('a')), 'the same words are the same list');
});

test('an advert that runs in a player of its own over the resting film comes after the film, from any server', () => {
  const box = { left: 100, top: 80, right: 1060, bottom: 620 };
  const at = (src: string, len: number, extra: any = {}) => ({ box, src: `https://cdn.test/${src}`, len, large: true, qualifies: true, w: 960, h: 540, seen: true, started: true, playing: false, ...extra });
  const order = (...list: any[]) => D.rankPlayers(D.markFront(list)).map((item: any) => item.src.split('/').pop());
  assert.deepEqual(order(at('film', 361), at('spot', 15, { playing: true })), ['film', 'spot']);
  assert.deepEqual(order(at('film', 361), at('clip', 15, { playing: true, box: { left: 100, top: 900, right: 1060, bottom: 1440 } })), ['clip', 'film'], 'two films in two places: the running one');
  assert.deepEqual(order(at('slide', 90, { large: false, qualifies: false }), at('clip', 15, { playing: true })), ['clip'], 'a hidden slide in the same place is no film behind it');
  assert.equal(D.markFront([at('film', 361)])[0].box, undefined, 'the place is not reported');
  const ranked = (film: any) => D.rankPlayers(D.markFront([film, at('spot', 15, { playing: true })]));
  assert.deepEqual(ranked(at('film', 0)).map((player: any) => Boolean(player.over)), [true, false], 'the film below has not said its length: the app is told, and decides when it has read it');
  assert.equal(ranked(at('film', 20))[0].over, undefined);
});

test('only the lock of the film the person watches counts: an advert\'s own says nothing about it', () => {
  const film = { src: 'https://site.test/film.mp4', large: true, qualifies: true, playing: true, w: 900, h: 500, len: 600, frame: 0 }, spot = { src: 'https://ads.test/spot.mp4', large: true, qualifies: true, protected: true, w: 300, h: 200, len: 9, frame: 7 };
  const streams = [{ url: film.src, kind: 'file' }];
  assert.equal(D.decide({ url: 'https://site.test/watch', elements: [film, spot], streams }).protected, false);
  assert.equal(D.decide({ url: 'https://site.test/watch', elements: [{ ...film, protected: true }, { ...spot, protected: false }], streams }).protected, true);
  assert.deepEqual(D.rankPlayers([spot, film]).map((player: any) => player.frame), [0, 7], 'the app learns which frame a player is in');
});
test('the extension and the app tell films apart by the same rule', async () => {
  const { telling, sameAddress } = await import('../electron/page-lists');
  const names = ['id', 'v', 'video', 'n', 'token', 'accessToken', 'X-Amz-Date', 'expires', 'sig', 'hash', 'session', 'e', 't', 'ts', 'user', 'range', 'bytestart', 'x', '_', '_HLS_msn', 'Key-Pair-Id', 'episode', 'file'];
  const values = ['1', 'main', '1700000000', '1700000000000', '0.123456789', '8f14e45fceea167a5a36', 'lecture-01-intro.mp4', ''];
  for (const name of names) for (const value of values) for (const loosely of [false, true]) assert.equal(D.telling(name, value, loosely), telling(name, value, loosely), `${name}=${value} ${loosely}`);
  for (const [a, b, same] of [['video=lecture-01-intro.mp4', 'video=lecture-02-basics.mp4', false], ['v=1&token=a', 'v=1&token=b', true]] as const) {
    const [one, two] = [a, b].map(query => `https://cdn.test/get?${query}`);
    assert.deepEqual([D.steadyPath(one) === D.steadyPath(two), sameAddress(one, two)], [same, same]);
  }
});

test('the film chosen before is found again by its address or its name, and only while its length does not say otherwise', () => {
  const page = 'https://page.test/player', film = (id: string, extra: any = {}) => ({ key: `https://cdn.test/${id}|${id}`, url: `https://cdn.test/${id}`, title: 'Site', ...extra });
  const same = (items: any[], wanted: any) => D.sameItem(items, wanted, page)?.key ?? null;
  assert.equal(same([film('b'), film('a')], film('a')), film('a').key);
  assert.equal(same([film('b', { url: 'https://cdn.test/a?token=2', duration: 100.4 })], film('a', { url: 'https://cdn.test/a?token=1', duration: 100 })), film('b').key);
  assert.equal(same([film('b', { duration: 100 })], film('a', { duration: 100 })), film('b').key, 'a new address for the same name and length');
  const made = (id: string, duration?: number) => ({ key: `${page}|${id}`, url: page, title: 'Site', duration });
  assert.equal(same([made('b', 2400)], made('a', 100)), null, 'a list that the page made has the page for its address');
  assert.equal(same([made('b', 100)], made('a', 100)), made('b').key);
  assert.equal(same([made('b')], made('a')), null);
  assert.equal(same([film('b')], film('a')), null, 'nothing but the name of the site');
  assert.equal(same([film('b', { duration: 2400 })], film('a')), null);
  assert.equal(same([film('a', { duration: 2400 })], film('a', { duration: 7 })), null, 'another film under the same address');
  assert.equal(same([film('b')], undefined), film('b').key);
});
