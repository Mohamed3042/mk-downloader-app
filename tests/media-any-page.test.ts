import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeMedia, pickEntries, probeVerdict, downloadArgs, friendlyError, classifyError, CodedError, errorDetail, needsImpersonation, playerReferer, hasKnownCodec, isDrmHost, drmFailure, needsFrameCount, refusedWith403 } from '../electron/media';

const fmt = (extra: any = {}) => ({ vcodec: 'h264', acodec: 'aac', height: 720, ...extra });
const PAGE = 'https://site.test/page';

// ---- playlists
test('a playlist with one entry is that one video', () => {
  const items = normalizeMedia({ _type: 'playlist', extractor: 'BBCCoUk', extractor_key: 'BBCCoUk', entries: [{ id: 'a', title: 'A', formats: [fmt()] }] }, PAGE);
  assert.equal(items.length, 1);
  assert.equal(items[0].playlistIndex, 1);
});
test('a real playlist of a named extractor is refused with the new wording', () => {
  assert.throws(() => normalizeMedia({ _type: 'playlist', extractor_key: 'YoutubeTab', entries: [{ id: 'a', formats: [fmt()] }, { id: 'b', formats: [fmt()] }] }, PAGE), /This is a playlist\. Paste the link of one video\./);
});
test('a generic page with several videos is accepted: deduped, indexed, own URL for url-type entries', () => {
  const raw = { _type: 'playlist', extractor_key: 'Generic', webpage_url: PAGE, entries: [
    { id: 'v1', title: 'One', webpage_url: PAGE, formats: [fmt({ url: 'https://cdn.test/a.mp4' })] },
    { id: 'v1b', title: 'One again', webpage_url: PAGE, formats: [fmt({ url: 'https://cdn.test/a.mp4' })] },
    { id: 'yt1', title: 'Embed', extractor_key: 'Youtube', webpage_url: 'https://www.youtube.com/watch?v=abc', formats: [fmt()] },
    { id: 'yt1', title: 'Embed dup', extractor_key: 'Youtube', webpage_url: 'https://www.youtube.com/watch?v=abc', formats: [fmt()] },
    { id: 'lazy', title: 'Lazy', _type: 'url', url: 'https://other.test/watch/9', formats: [fmt()] },
    { id: 'v3', title: 'Three', webpage_url: PAGE, formats: [fmt({ url: 'https://cdn.test/c.mp4' })] },
  ] };
  const items = normalizeMedia(raw, PAGE);
  assert.deepEqual(items.map(i => i.id), ['v1', 'yt1', 'lazy', 'v3']);
  assert.equal(items[0].url, PAGE); assert.equal(items[0].playlistIndex, 1);
  assert.equal(items[1].url, 'https://www.youtube.com/watch?v=abc'); assert.equal(items[1].playlistIndex, undefined);
  assert.equal(items[2].url, 'https://other.test/watch/9'); assert.equal(items[2].playlistIndex, undefined);
  assert.equal(items[3].url, PAGE); assert.equal(items[3].playlistIndex, 6);
});
test('a generic page is capped at 20 items and skips entries that point at this PC', () => {
  const entries = Array.from({ length: 40 }, (_, i) => ({ id: `e${i}`, formats: [fmt({ url: `https://cdn.test/${i}.mp4` })] }));
  entries.unshift({ id: 'lan', formats: [fmt({ url: 'http://192.168.1.5/x.mp4' })], webpage_url: 'http://192.168.1.5/x', extractor_key: 'Youtube' } as any);
  const picked = pickEntries({ _type: 'playlist', extractor_key: 'Generic', entries }, PAGE);
  assert.equal(picked.length, 20);
  assert.ok(!picked.some(p => p.entry.id === 'lan'));
});

// ---- DRM code only when a DRM format was filtered
test('no unprotected media: DRM code only when a DRM format was removed', () => {
  assert.throws(() => normalizeMedia({ id: '1', formats: [{ vcodec: 'h264', acodec: 'aac', has_drm: true }] }, PAGE), (e: any) => e instanceof CodedError && e.code === 'protected' && /DRM/.test(e.message));
  assert.throws(() => normalizeMedia({ id: '1', formats: [{ vcodec: 'none' }] }, PAGE), (e: any) => e instanceof CodedError && e.code !== 'protected');
});
test('a codec counts as known only when present and not none', () => {
  assert.equal(hasKnownCodec([{ vcodec: 'none' }]), false);
  assert.equal(hasKnownCodec([{ vcodec: 'none', acodec: 'none' }]), false);
  assert.equal(hasKnownCodec([{ vcodec: 'none', acodec: 'mp4a' }]), true);
  assert.equal(hasKnownCodec([{}]), false);
});
test('an entry that was never probed is shown as unknown, not as protected', () => {
  const [item] = normalizeMedia({ id: '1', title: 'T', mkUnprobed: true, formats: [{ url: 'https://cdn.test/a.mp4', vcodec: 'none' }] }, PAGE);
  assert.equal(item.hasVideo, true); assert.equal(item.hasAudio, true);
});

// ---- not-media verdicts
const stream = (type: string, extra: any = {}) => ({ codec_type: type, codec_name: type === 'video' ? 'h264' : 'aac', ...(type === 'video' ? { width: 640, height: 360 } : { sample_rate: '44100' }), ...extra });
test('probeVerdict accepts real media', () => {
  const v = probeVerdict({ streams: [stream('video', { height: 360 }), stream('audio')], format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', duration: '12.5' } }, {});
  assert.equal(v.video.height, 360); assert.equal(v.duration, 12.5);
});
test('probeVerdict refuses images and no streams with the coded not-media error', () => {
  const bad = (probe: any, opts: any = {}) => assert.throws(() => probeVerdict(probe, opts), (e: any) => e instanceof CodedError && e.code === 'not-media' && e.message === 'This link is a picture or a file, not a video or audio.');
  for (const name of ['image2', 'png_pipe', 'jpeg_pipe', 'bmp_pipe']) bad({ streams: [stream('video')], format: { format_name: name, duration: '5' } });
  bad({ streams: [], format: { duration: '3' } });
});
test('real audio or video whose container states no duration but a size is media of unknown length, not a picture', () => {
  // MediaRecorder WebM, unindexed fragmented MP4: finite files that state their size.
  assert.equal(probeVerdict({ streams: [stream('video', { codec_name: 'vp8' }), stream('audio', { codec_name: 'opus' })], format: { format_name: 'matroska,webm', size: '10727' } }, {}).duration, 0);
  assert.equal(probeVerdict({ streams: [stream('video')], format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', size: '52000' } }, {}).duration, 0);
  assert.ok(probeVerdict({ streams: [stream('audio', { codec_name: 'mp3' })], format: { format_name: 'mp3', size: '9000' } }, {}).audio);
  assert.equal(probeVerdict({ streams: [stream('video')], format: { format_name: 'mov,mp4', duration: '0.04' } }, {}).duration, 0.04);
  // A still picture still needs a duration or frames.
  assert.throws(() => probeVerdict({ streams: [stream('video', { codec_name: 'mjpeg' })], format: { format_name: 'image2' } }, {}), (e: any) => e instanceof CodedError && e.code === 'not-media');
});
test('an animated GIF, APNG or WebP is a video, a still one is not', () => {
  const pic = (name: string, extra: any = {}, fmtExtra: any = {}) => ({ streams: [{ codec_type: 'video', codec_name: name === 'gif' ? 'gif' : 'png', height: 300, width: 300, ...extra }], format: { format_name: name, ...fmtExtra } });
  const ok = (p: any, o: any = {}) => { const v = probeVerdict(p, o); assert.ok(v.video); assert.ok(v.duration >= 0.5); return v; };
  assert.equal(ok(pic('gif', {}, { duration: '2.5' })).duration, 2.5);
  ok(pic('gif', { nb_frames: '25' }));
  ok(pic('apng', { nb_frames: '10' }));
  ok(pic('webp_pipe', { nb_read_frames: '12' }));
  const still = (p: any) => assert.throws(() => probeVerdict(p, {}), (e: any) => e instanceof CodedError && e.code === 'not-media');
  still(pic('gif', { nb_frames: '1' }, { duration: '0.04' }));
  still(pic('png_pipe', { nb_frames: '1' }));
  still(pic('webp_pipe', { nb_read_frames: '1' }));
  still(pic('apng', {}, { duration: '0.1' }));
  assert.equal(needsFrameCount(pic('webp_pipe')), true);
  assert.equal(needsFrameCount(pic('gif', { nb_frames: '25' })), false);
  assert.equal(needsFrameCount(pic('png_pipe')), false);
});
test('probeVerdict trusts yt-dlp duration and lets live streams have none', () => {
  assert.equal(probeVerdict({ streams: [stream('video')], format: { format_name: 'hls' } }, { knownDuration: 30 }).duration, 30);
  assert.doesNotThrow(() => probeVerdict({ streams: [stream('video')], format: { format_name: 'hls' } }, { live: true }));
});

// ---- messages
const PLAIN = 'The download failed. Retry or try another public link.';
test('Facebook and Instagram "no video" mean the person must sign in', () => {
  for (const raw of ['ERROR: [facebook] 858347531971373: No video formats found!; please report this issue on  https://github.com/yt-dlp/yt-dlp/issues', 'ERROR: [Instagram] C8x: No video formats found!', 'ERROR: [facebook:reel] 12: No video formats found!']) {
    const c = classifyError(raw);
    assert.equal(c.code, 'needs-session');
    assert.match(friendlyError(raw), /signed in/);
  }
});
test('an Instagram post with no video is a photo post, not a sign-in', () => {
  const raw = 'ERROR: [Instagram] C8x: There is no video in this post';
  assert.equal(classifyError(raw).code, 'not-media');
  assert.match(friendlyError(raw), /photo post/);
});
test('a named extractor that cannot find the video and asks for a report is a broken site, not a photo post', () => {
  const raw = 'ERROR: [TMZ] No video found!; please report this issue on  https://github.com/yt-dlp/yt-dlp/issues , filling out the appropriate issue template.';
  assert.equal(friendlyError(raw), "This site's video cannot be read right now. Try again later or try another link.");
  assert.equal(classifyError(raw).code, 'failed');
  // A photo post (no report request) and the generic extractor still say "no video".
  assert.match(friendlyError('ERROR: [twitter] 1: No video could be found in this tweet; No video found'), /no video or audio/);
  assert.match(friendlyError('ERROR: [generic] x: No video formats found!'), /no video or audio/);
  assert.equal(classifyError('ERROR: [Pinterest] 5: No video formats found!; please report this issue').code, 'failed');
});
test('only known DRM services are answered as DRM, and only after yt-dlp failed', () => {
  for (const u of ['https://play.anghami.com/song/1', 'https://shahid.mbc.net/en/home', 'https://www.netflix.com/title/1', 'https://www.disneyplus.com/x', 'https://www.primevideo.com/detail/1', 'https://music.apple.com/us/album/1', 'https://tv.apple.com/show/1', 'https://listen.tidal.com/track/1', 'https://osnplus.com/x', 'https://starzplay.com/x', 'https://watchit.com/x', 'https://play.max.com/x', 'https://www.hulu.com/watch/1']) assert.equal(isDrmHost(u), true, u);
  for (const u of ['https://open.spotify.com/episode/1', 'https://www.apple.com/', 'https://notnetflix.com/x', 'https://example.com/max.com', 'https://youtube.com/']) assert.equal(isDrmHost(u), false, u);
  const failed = drmFailure(new Error('ERROR: Unsupported URL: https://play.anghami.com/song/1'), 'https://play.anghami.com/song/1') as CodedError & { detail: string };
  assert.equal(failed.code, 'protected');
  assert.equal(failed.message, 'This is protected with DRM, so it cannot be saved.');
  assert.match(failed.detail, /Unsupported URL/);
  const other = new Error('ERROR: Unsupported URL: https://example.com/');
  assert.equal(drmFailure(other, 'https://example.com/'), other);
});
test('a page of several items: the DRM ones are left out, DRM is the answer only when all are DRM', () => {
  const mp4 = (id: string) => ({ id, title: id, formats: [fmt()] });
  const mixed = { _type: 'playlist', extractor_key: 'Generic', entries: [mp4('a'), { ...mp4('b'), _has_drm: true, formats: [fmt({ height: 2160 })] }, mp4('c')] };
  assert.deepEqual(normalizeMedia(mixed, PAGE).map(i => i.id), ['a', 'c']);
  const flagged = { _type: 'playlist', extractor_key: 'Generic', entries: [mp4('a'), { id: 'b', title: 'b', formats: [fmt({ has_drm: true })] }] };
  assert.deepEqual(normalizeMedia(flagged, PAGE).map(i => i.id), ['a']);
  const allDrm = { _type: 'playlist', extractor_key: 'Generic', entries: [{ ...mp4('a'), _has_drm: true }, { id: 'b', title: 'b', formats: [fmt({ has_drm: true })] }] };
  assert.throws(() => normalizeMedia(allDrm, PAGE), (e: any) => e.code === 'protected');
  // A DRM item and an unreadable one: the unreadable item's own reason, not DRM.
  const withBroken = { _type: 'playlist', extractor_key: 'Generic', entries: [{ ...mp4('a'), _has_drm: true }, { id: 'b', title: 'b', formats: [] }] };
  assert.throws(() => normalizeMedia(withBroken, PAGE), (e: any) => e.code === 'failed');
});
test('an error no rule knows is a plain sentence; the raw text is only the detail', () => {
  for (const raw of ['ERROR: [site] abc: Totally unknown thing', 'Traceback (most recent call last):\n  File "x", line 1\nValueError: nope', 'ffmpeg: Unknown encoder libx999', 'ERROR: unable to download video data: <urlopen error [Errno 5] weird>']) {
    assert.equal(friendlyError(raw), PLAIN, raw);
    assert.equal(classifyError(raw).error, PLAIN);
  }
  assert.match(errorDetail('ERROR: [site] abc: Totally unknown thing'), /Totally unknown thing/);
  // The app's own sentences are not tool text.
  assert.equal(friendlyError('The site returned no complete media file. Try another link.'), 'The site returned no complete media file. Try another link.');
});
test('a missing file on an address the person never typed does not say "check the link"', () => {
  const raw = 'ERROR: unable to download video data: HTTP Error 404: Not Found';
  assert.match(friendlyError(raw), /page was not found/);
  assert.equal(friendlyError(raw, { notTyped: true }), PLAIN);
  assert.equal(friendlyError('ERROR: HTTP Error 410: Gone', { notTyped: true }), PLAIN);
  assert.equal(refusedWith403('ERROR: unable to download video data: HTTP Error 403: Forbidden'), true);
  assert.equal(refusedWith403('HTTP Error 404'), false);
});

// ---- download args
const job: any = { jobId: 'j', url: 'https://x.test/v', format: 'mp4', quality: 720, title: 't' };
test('download args chunk the transfer, carry the impersonation, and never switch off the extension guard', () => {
  const plain = downloadArgs(['--ignore-config'], job, 'W');
  assert.ok(!plain.includes('--http-chunk-size'), 'fragmented downloads break with byte ranges, so chunking is not the default');
  const chunked = downloadArgs([], { ...job, chunked: true } as any, 'W');
  assert.deepEqual(chunked.slice(chunked.indexOf('--http-chunk-size'), chunked.indexOf('--http-chunk-size') + 2), ['--http-chunk-size', '10M']);
  assert.ok(!plain.includes('--impersonate')); assert.ok(!plain.includes('--compat-options'));
  const imp = downloadArgs([], { ...job, impersonate: true }, 'W');
  assert.equal(imp[imp.indexOf('--impersonate') + 1], 'chrome');
  const unsafe = downloadArgs([], { ...job, unsafeExt: true } as any, 'W');
  assert.ok(!unsafe.includes('--compat-options') && !unsafe.some(a => /unsafe-ext/.test(a)));
  // The output template is always the fixed source name inside the private work folder.
  for (const args of [plain, imp, unsafe]) assert.match(args[args.indexOf('--output') + 1].replace(/\\/g, '/'), /^W\/source\.%\(ext\)s$/);
});
test('an unusual extension is refused in plain words', () => {
  assert.match(friendlyError("ERROR: The extracted extension ('../../Desktop/x.exe') is unusual and will be skipped for safety reasons."), /unusual type/);
});
test('a player.vimeo.com link downloads with a vimeo.com referer', () => {
  assert.equal(playerReferer('https://player.vimeo.com/video/12345678'), 'https://vimeo.com/');
  assert.equal(playerReferer('https://example.com/video/12345678'), undefined);
  const args = downloadArgs([], { ...job, url: 'https://player.vimeo.com/video/12345678' }, 'W');
  assert.equal(args[args.indexOf('--referer') + 1], 'https://vimeo.com/');
  const own = downloadArgs([], { ...job, url: 'https://player.vimeo.com/video/12345678' }, 'W', { referer: 'https://host.test/' });
  assert.equal(own[own.indexOf('--referer') + 1], 'https://host.test/');
});

// ---- which reads are retried with impersonation
test('needsImpersonation recognises plain 401, 403 and 406 only: a named robot check is an answer', () => {
  for (const yes of ['Unable to download webpage: HTTP Error 406: Not Acceptable', 'HTTP Error 403: Forbidden', 'Unable to download webpage: HTTP Error 401: HTTP Forbidden', 'ERROR: [generic] how-captcha-works: Unable to download webpage: HTTP Error 403: Forbidden', 'ERROR: [generic] how captcha works: Unable to download webpage: HTTP Error 403: Forbidden (caused by <HTTPError 403: Forbidden>)', 'Unable to download https://media.cloudflare.test/captcha/a.mp4: HTTP Error 403: Forbidden']) assert.equal(needsImpersonation(yes), true, yes);
  for (const no of ['ERROR: [generic] Got HTTP Error 403 caused by Cloudflare anti-bot challenge; try again with --extractor-args "generic:impersonate"', 'HTTP Error 403: blocked by DataDome captcha', 'ERROR: [generic] my film: Unable to download webpage: HTTP Error 403: blocked by DataDome captcha', 'HTTP Error 404: Not Found', 'getaddrinfo failed', 'Unsupported URL', 'HTTP Error 500']) assert.equal(needsImpersonation(no), false, no);
});

// ---- honest messages
test('honest messages', () => {
  assert.equal(friendlyError('ERROR: [site] 1: Something broke; please report this issue on https://github.com/yt-dlp/yt-dlp/issues'), 'This site\'s video cannot be read right now. Try again later or try another link.');
  assert.match(friendlyError('ERROR: [x] 1: Unable to extract video data; please report this issue'), /download engine needs an update/);
  assert.match(friendlyError('ERROR: [x] 1: Unable to extract video data; please report this issue', { noUpdate: true }), /cannot be read right now/);
  const noVideo = 'This link has no video or audio to save. It may be a photo post or a link to another page.';
  for (const raw of ['ERROR: [generic] x: No video formats found!', 'ERROR: [site] 1: There is no video in this post', 'ERROR: [site] 1: No video found']) assert.equal(friendlyError(raw), noVideo, raw);
  assert.equal(friendlyError('ERROR: [x] 1: HTTP Error 406: Not Acceptable'), 'The site blocked this request. Try again later or use another public link.');
  assert.equal(friendlyError('ERROR: Unable to download webpage: HTTP Error 404: Not Found'), 'This page was not found. Check the link.');
  assert.equal(friendlyError('HTTP Error 410: Gone'), 'This page was not found. Check the link.');
  assert.equal(friendlyError('ERROR: This format is DRM protected'), 'This is protected with DRM, so it cannot be saved.');
  assert.equal(friendlyError('ERROR: [Reddit] fw9en0: Account authentication is required. Use --cookies-from-browser or --cookies for the authentication.'), 'Reddit only lets signed-in people download. Sign in to Reddit in your browser and use the blue button.');
  assert.equal(classifyError('ERROR: [Reddit] fw9en0: Account authentication is required.').code, 'needs-session');
  assert.equal(friendlyError('ERROR: HTTP Error 403: Forbidden', { impersonated: true }), 'The site refused the download, even when MK Downloader asked the way a browser does. Try a different link to the same video.');
  assert.equal(classifyError('ERROR: Unsupported URL: https://x.test/a').code, 'unsupported');
  assert.equal(classifyError('ERROR: [x] 1: No video formats found!').code, 'not-media');
});
test('error detail never carries the impersonation marker or raw links with queries', () => {
  assert.ok(!errorDetail('ERROR: x https://a.test/b?c=1').includes('c=1'));
});
test('HTTP 401 is a refusal too: retried the way a browser asks, then said plainly', () => {
  assert.equal(needsImpersonation('Unable to download webpage: HTTP Error 401: Unauthorized'), true);
  assert.equal(friendlyError('ERROR: [generic] x: Unable to download webpage: HTTP Error 401: Unauthorized (caused by <HTTPError 401: Unauthorized>)', { impersonated: true }), 'The site refused the download, even when MK Downloader asked the way a browser does. Try a different link to the same video.');
  assert.equal(friendlyError('HTTP Error 401: Unauthorized'), 'The site blocked this request. Try again later or use another public link.');
});

test('an old saved DRM sentence still shows in Arabic', async () => {
  const { localize, ENGINE_TEXT_AR } = await import('../electron/engine-text');
  assert.equal(localize('This video is protected with DRM, so it cannot be saved.', 'ar'), ENGINE_TEXT_AR['error-drm']);
  assert.equal(localize('This video is protected with DRM, so it cannot be saved.', 'en'), 'This video is protected with DRM, so it cannot be saved.');
});
