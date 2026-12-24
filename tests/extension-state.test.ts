import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// @ts-expect-error plain JS shared with the extension, no typings
await import('../extension/lib/detect.js');
// @ts-expect-error plain JS shared with the extension, no typings
await import('../extension/lib/tabstate.js');
// @ts-expect-error plain JS shared with the extension, no typings
await import('../extension/lib/strings.js');
const D = (globalThis as any).MKDetect;
const T = (globalThis as any).MKTab;
const S = (globalThis as any).MKStrings;

test('the same address loaded again is a new page; the first load id is adopted', () => {
  const tab = T.blankTab(1, 'https://a.test/watch?v=1');
  assert.equal(T.needsReset(tab, { pageUrl: 'https://a.test/watch?v=1', loadId: 'a' }), false, 'first id adopted');
  tab.loadId = 'a';
  assert.equal(T.needsReset(tab, { pageUrl: 'https://a.test/watch?v=1', loadId: 'a' }), false);
  assert.equal(T.needsReset(tab, { pageUrl: 'https://a.test/watch?v=1', loadId: 'b' }), true, 'reload of the same URL');
  assert.equal(T.needsReset(tab, { pageUrl: 'https://a.test/watch?v=2', loadId: 'a' }), true, 'another video');
  assert.equal(T.needsReset(tab, { loadId: 'a' }), false);
});

test('a frame with nothing left is removed, not stored empty', () => {
  const tab = T.blankTab(1, 'https://a.test/');
  T.recordReport(tab, 3, { frameUrl: 'https://player.test/e/1', elements: [{ src: 'https://cdn.test/v.mp4', qualifies: true }] }, 100);
  assert.deepEqual(Object.keys(tab.frames), ['3']);
  assert.equal(tab.scannedAt, 100);
  T.recordReport(tab, 3, { elements: [], embed: null }, 200);
  assert.deepEqual(Object.keys(tab.frames), []);
});

test('a swapped video clears the quality list and the old streams, keeps the fresh ones', () => {
  const tab = T.blankTab(1, 'https://a.test/');
  T.addStream(tab, { url: 'https://cdn.test/old.m3u8', kind: 'hls' }, 1_000);
  T.addStream(tab, { url: 'https://cdn.test/new.m3u8', kind: 'hls' }, 9_000);
  Object.assign(tab, { items: [{ key: 'x' }], inspectId: 'i1', inspectError: { code: 'failed' } });
  T.applySwap(tab, {}, 10_000);
  assert.equal(tab.items, null);
  assert.equal(tab.inspectId, null);
  assert.equal(tab.inspectError, null);
  assert.deepEqual(tab.streams.map((stream: any) => stream.url), ['https://cdn.test/new.m3u8']);
});

test('what was read before a swap is only set aside: the list read ahead for the next film comes back when it is used', () => {
  const tab = T.blankTab(1, 'https://a.test/');
  T.addStream(tab, { url: 'https://cdn.test/next.m3u8', kind: 'hls', list: 'L-2', frame: 0, asked: 0 }, 1_000);
  T.applySwap(tab, {}, 10_000);
  assert.deepEqual([tab.streams.length, tab.past.map((stream: any) => stream.list)], [0, ['L-2']]);
  assert.equal(T.addStream(tab, { url: 'https://cdn.test/next.m3u8', kind: 'hls' }, 11_000), true);
  assert.deepEqual([tab.past.length, tab.streams[0].list, tab.streams[0].at], [0, 'L-2', 11_000]);
  Object.assign(tab, { items: [{ key: 'x' }] });
  T.applySwap(tab, { renewed: true }, 90_000);
  assert.deepEqual([tab.items, tab.streams.length], [null, 1], 'a new player in the old one\'s place may play what was read long ago');
  const next = T.nextPage(tab, 'https://a.test/2', { sameDocument: true }, 90_000);
  assert.deepEqual([next.streams.length, next.past.length], [0, 1]);
  next.lastLoadId = 'one';
  T.adoptLoad(next, 'two');
  assert.equal(next.past.length, 0, 'another document has nothing to do with it');
});

test('a full stream list drops the oldest, so the newest manifest is never lost', () => {
  const tab = T.blankTab(1, 'https://a.test/');
  for (let n = 0; n < T.MAX_STREAMS + 3; n += 1) T.addStream(tab, { url: `https://cdn.test/${n}.m3u8`, kind: 'hls' }, n);
  assert.equal(tab.streams.length, T.MAX_STREAMS);
  assert.equal(tab.streams.at(-1).url, `https://cdn.test/${T.MAX_STREAMS + 2}.m3u8`);
  assert.equal(T.addStream(tab, { url: tab.streams.at(-1).url, kind: 'hls', bytes: 5 }), false, 'a repeat only updates the size');
});

test("a frame's own address is the referer of that frame's media", () => {
  const tab = T.blankTab(1, 'https://a.test/page');
  T.recordReport(tab, 0, { frameUrl: 'https://a.test/page', elements: [{ src: 'https://a.test/own.mp4', qualifies: true }] });
  T.recordReport(tab, 2, { frameUrl: 'https://player.test/embed/9', elements: [{ src: 'https://cdn.test/in-frame.mp4', qualifies: true }, { src: 'blob:x', qualifies: true }, { src: 'https://cdn.test/deco.mp4', qualifies: false }] });
  assert.deepEqual(T.directSources(tab, tab.url), [
    { url: 'https://a.test/own.mp4', referer: 'https://a.test/page', frame: 0 },
    { url: 'https://cdn.test/in-frame.mp4', referer: 'https://player.test/embed/9', frame: 2 }
  ]);
});

test('cookies: only the page and the requested stream, never from a private window', () => {
  assert.deepEqual(D.cookieScope({ incognito: false, pageUrl: 'https://www.youtube.com/watch?v=1', targetUrl: 'https://rr1.googlevideo.com/x.m3u8' }).urls,
    ['https://www.youtube.com/watch?v=1', 'https://rr1.googlevideo.com/x.m3u8']);
  assert.deepEqual(D.cookieScope({ pageUrl: 'https://a.test/v', targetUrl: 'https://a.test/v' }).urls, ['https://a.test/v'], 'no duplicates');
  assert.deepEqual(D.cookieScope({ pageUrl: 'chrome://extensions', targetUrl: 'javascript:alert(1)' }).urls, [], 'only http(s)');
  assert.deepEqual(D.cookieScope({ incognito: true, pageUrl: 'https://a.test/', targetUrl: 'https://a.test/v.mp4' }), { refuse: true, urls: [] });
});

test('the sniffer wakes for media requests and for XHR whose URL names a manifest or media file', () => {
  assert.equal(D.isSniffCandidate('https://cdn.test/anything', 'media'), true);
  assert.equal(D.isSniffCandidate('https://cdn.test/live/master.m3u8?token=1', 'xmlhttprequest'), true);
  assert.equal(D.isSniffCandidate('https://cdn.test/a/manifest.mpd', 'other'), true);
  assert.equal(D.isSniffCandidate('https://cdn.test/v/talk.mp4', 'xmlhttprequest'), true);
  assert.equal(D.isSniffCandidate('https://cdn.test/v/talk.webm', 'xmlhttprequest'), true);
  assert.equal(D.isSniffCandidate('https://cdn.test/a.m4a', 'xmlhttprequest'), true);
  assert.equal(D.isSniffCandidate('https://cdn.test/a.mp3', 'xmlhttprequest'), true);
  assert.equal(D.isSniffCandidate('https://social.test/api/feed?cursor=9', 'xmlhttprequest'), false);
  assert.equal(D.isSniffCandidate('https://social.test/api/log', 'other'), false);
  assert.equal(D.isSniffCandidate('https://cdn.test/app.js', 'script'), false);
  assert.equal(D.isSniffCandidate('https://cdn.test/live/master.m3u8', 'image'), false);
});

test('one list feeds the classifier, the request filter and the link menu', () => {
  const patterns = D.sniffPatterns();
  for (const ext of ['m3u8', 'mpd', 'mp4', 'webm', 'm4a', 'mp3']) assert.ok(patterns.includes(`*://*/*.${ext}*`), ext);
  /* Everything the classifier treats as a file by extension is also woken for. */
  for (const ext of ['mp4', 'm4v', 'webm', 'mov', 'mkv', 'ogv', 'mp3', 'm4a', 'ogg', 'oga', 'opus', 'flac', 'wav', 'aac']) {
    assert.ok(patterns.includes(`*://*/*.${ext}*`), ext);
    assert.equal(D.classifyRequest({ url: `https://cdn.test/f.${ext}`, type: 'xmlhttprequest', mime: '', bytes: 5_000_000 }), 'file', ext);
  }
  assert.ok(D.linkMenuPatterns().includes('*://*.youtube.com/*'));
  assert.ok(D.linkMenuPatterns().includes('*://*/*.m3u8*'));
});

test('strings: platform wording, placeholders, language fallback, and every key used exists', () => {
  S.setContext({ lang: 'en', platform: 'win' });
  assert.match(S.t('unverified.body'), /tray/);
  S.setContext({ platform: 'mac' });
  assert.match(S.t('unverified.body'), /menu bar/);
  assert.equal(S.t('action.reveal'), 'Show in Finder');
  S.setContext({ platform: 'win' });
  assert.equal(S.t('action.reveal'), 'Show in folder');
  assert.equal(S.t('footer.hide', { site: 'youtube.com' }), 'Hide on youtube.com');
  assert.equal(S.t('no.such.key'), 'no.such.key');
  S.setContext({ lang: 'ar' });
  assert.equal(S.t('panel.close'), 'إغلاق', 'the Arabic table answers');
  const fallback = S.tables.ar['panel.close'];
  delete S.tables.ar['panel.close'];
  assert.equal(S.t('panel.close'), 'Close', 'a key missing from the Arabic table falls back to English');
  S.tables.ar['panel.close'] = fallback;
  S.setContext({ lang: 'en' });
  const used = new Set<string>();
  for (const file of ['background.js', 'content.js']) {
    for (const match of fs.readFileSync(new URL(`../extension/${file}`, import.meta.url), 'utf8').matchAll(/\bt\('([\w.-]+)'/g)) used.add(match[1]);
  }
  assert.ok(used.size > 20, 'the code asks for its words by key');
  for (const key of used) {
    const found = key in S.tables.en || `${key}.win` in S.tables.en || `${key}.mac` in S.tables.en;
    assert.ok(found, `missing string ${key}`);
  }
});

test('an ad element is never a direct source', () => {
  const tab = T.blankTab(1, 'https://www.example.com/news/videos/x');
  const ad = 'https://redirector.gvt1.com/videoplayback/id/1/itag/18/source/dclk_video_ads/file/file.mp4';
  T.recordReport(tab, 0, { frameUrl: tab.url, elements: [{ src: ad, qualifies: true }, { src: 'https://cdn.test/real.mp4', qualifies: true }] });
  assert.deepEqual(T.directSources(tab, tab.url), [{ url: 'https://cdn.test/real.mp4', referer: tab.url, frame: 0 }]);
});

test('a page that changes its address keeps the film it has just started; a new document does not', () => {
  const tab = T.blankTab(1, 'https://a.test/1', { loadId: 'L' });
  T.addStream(tab, { url: 'https://cdn.test/old.m3u8', kind: 'hls' }, 1000);
  T.addStream(tab, { url: 'https://cdn.test/new.m3u8', kind: 'hls' }, 9000);
  const moved = T.nextPage(tab, 'https://a.test/2', { sameDocument: true }, 10_000);
  assert.deepEqual(moved.streams.map((stream: any) => stream.url), ['https://cdn.test/new.m3u8']);
  assert.deepEqual(T.nextPage(tab, 'https://a.test/2', {}, 10_000).streams, []);
  const seen = T.blankTab(2, 'https://a.test/1');
  T.addStream(seen, { url: 'https://cdn.test/first.mp4', kind: 'file' }, 9000);
  T.recordReport(seen, 0, { elements: [{ src: 'https://cdn.test/first.mp4', qualifies: true, large: true }] }, 9500);
  assert.deepEqual(T.nextPage(seen, 'https://a.test/2', { sameDocument: true }, 10_000).streams, [], 'the old page was seen playing it');
  T.adoptLoad(moved, 'L');
  assert.equal(moved.streams.length, 1, 'the same document');
  const other = T.nextPage(tab, 'https://a.test/2', { sameDocument: true }, 10_000);
  T.adoptLoad(other, 'M');
  assert.equal(other.streams.length, 0, 'it was a new document after all');
});

test('a stream that moves to a new address, or is seen a second time, stays one entry', () => {
  const tab = T.blankTab(1, 'https://a.test/');
  assert.equal(T.addStream(tab, { url: 'https://cdn.test/a?t=1', kind: 'hls', referer: 'https://a.test/' }, 1), true);
  assert.equal(T.addStream(tab, { url: 'https://cdn.test/a?t=1', kind: 'hls', list: 'L-1', frame: 3, referer: 'https://frame.test/' }, 2), false);
  assert.equal(T.addStream(tab, { url: 'https://cdn.test/a?t=2', was: 'https://cdn.test/a?t=1', kind: 'hls', list: 'L-1', frame: 3 }, 3), false);
  assert.deepEqual([tab.streams.length, tab.streams[0].url, tab.streams[0].list, tab.streams[0].frame, tab.streams[0].referer], [1, 'https://cdn.test/a?t=2', 'L-1', 3, 'https://a.test/'], 'the browser\'s own word on the referer stays');
});

test('a full list drops old copies of a live address first and never the first list', () => {
  const tab = T.blankTab(1, 'https://a.test/');
  T.addStream(tab, { url: 'https://cdn.test/master.m3u8', kind: 'hls' }, 1);
  T.addStream(tab, { url: 'https://cdn.test/live.m3u8?t=0', kind: 'hls' }, 2);
  for (let index = 1; index < 40; index += 1) T.addStream(tab, { url: `https://cdn.test/live.m3u8?t=${index}`, kind: 'hls' }, 2 + index);
  for (let index = 0; index < 40; index += 1) T.addStream(tab, { url: `https://cdn.test/other-${index}.mp4`, kind: 'file' }, 50 + index);
  assert.equal(tab.streams.length, T.MAX_STREAMS);
  assert.equal(tab.streams[0].url, 'https://cdn.test/master.m3u8');
  assert.equal(tab.streams.at(-1).url, 'https://cdn.test/other-39.mp4');
});

test('small files that differ only in their numbers are parts, not films', () => {
  const tab = T.blankTab(1, 'https://a.test/');
  const add = (url: string) => T.addHint(tab, { url, small: true });
  assert.equal(add('https://cdn.test/clip.mp4'), true);
  add('https://cdn.test/p-1.mp4?x=1'); add('https://cdn.test/p-2.mp4'); add('https://cdn.test/p-3.mp4');
  assert.deepEqual(tab.hints.map((hint: any) => hint.url), ['https://cdn.test/clip.mp4']);
  assert.equal(add('https://cdn.test/p-4.mp4'), false);
  for (let index = 0; index < 20; index += 1) add(`https://cdn.test/${'abcdefghijklmnopqrstuvw'[index]}.mp4`);
  assert.ok(tab.hints.length <= 6);
});

test('the numbered parts of a stream never push its list out, and never look like films', () => {
  const tab = T.blankTab(1, 'https://a.test/');
  T.addStream(tab, { url: 'https://cdn.test/before.m3u8', kind: 'hls' }, 1);
  T.addStream(tab, { url: 'https://cdn.test/film.mpd', kind: 'dash' }, 2);
  for (let index = 1; index < 40; index += 1) T.addStream(tab, { url: `https://cdn.test/v/film_2160_${index}.m4v?x=${index}`, kind: 'file', byScript: true, bytes: 9e6 }, 2 + index);
  assert.deepEqual(tab.streams.map((stream: any) => stream.url), ['https://cdn.test/before.m3u8', 'https://cdn.test/film.mpd']);
  const gallery = T.blankTab(2, 'https://a.test/');
  T.addStream(gallery, { url: 'https://cdn.test/list.m3u8', kind: 'hls' }, 1);
  T.addStream(gallery, { url: 'https://cdn.test/second.m3u8', kind: 'hls' }, 2);
  for (let index = 1; index < 40; index += 1) T.addStream(gallery, { url: `https://cdn.test/film-${index}.mp4`, kind: 'file' }, 2 + index);
  assert.equal(gallery.streams.length, T.MAX_STREAMS, 'films that players open themselves stay films');
  assert.deepEqual(gallery.streams.slice(0, 2).map((stream: any) => stream.kind), ['hls', 'hls'], 'and push out no list');
});

test('one address has one speaker: the page itself before any frame, the browser\'s word before a frame\'s, else the first', () => {
  const FILM = 'https://cdn.test/film.m3u8', page = 'https://page.test/watch';
  const own = { url: FILM, kind: 'hls', list: 'page-1', frame: 0, referer: page }, advert = { url: FILM, kind: 'hls', list: 'ad-1', frame: 7, referer: 'https://ads.test/f', track: 'audio/mp4', fed: true };
  const asked = (frame: number, by = '') => ({ url: FILM, kind: 'hls', asked: frame, ...(by ? { by } : {}), sent: { authorization: String(frame) } });
  const after = (...streams: any[]) => { const tab = T.blankTab(1, page); for (const stream of streams) T.addStream(tab, { ...stream }); const [one] = tab.streams; return [one.list, one.sent?.authorization, one.track, T.frameOf(tab, one)]; };
  assert.deepEqual(after(asked(0), own, advert), ['page-1', '0', undefined, 0]);
  assert.deepEqual(after(advert, own, asked(0)), ['page-1', '0', undefined, 0]);
  assert.deepEqual(after(advert, asked(7), asked(0), own), ['page-1', '0', undefined, 0], 'nor by asking first');
  assert.deepEqual(after(asked(7), advert), ['ad-1', '7', 'audio/mp4', 7], 'a film that lives in a frame is that frame\'s');
  assert.deepEqual(after(asked(-1, 'https://page.test'), advert), [undefined, '-1', undefined, 0], 'a worker of the page');
  assert.equal(after(asked(-1, 'https://ads.test'), own)[0], 'page-1');
});
test('a new player in the old one\'s place: what was read long before stays, marked, until it is asked for again', () => {
  const tab = T.blankTab(1, 'https://page.test/'), now = 1e6;
  T.addStream(tab, { url: 'https://cdn.test/one.m3u8', kind: 'hls', list: 'l-1', frame: 0 }, now - 60_000);
  T.addStream(tab, { url: 'https://cdn.test/two.m3u8', kind: 'hls', list: 'l-2', frame: 0 }, now - 100);
  T.applySwap(tab, { renewed: true }, now);
  assert.deepEqual(tab.streams.map((stream: any) => Boolean(stream.before)), [true, false]);
  T.addStream(tab, { url: 'https://cdn.test/one.m3u8', kind: 'hls', list: 'l-1', frame: 0 }, now + 5);
  assert.deepEqual(tab.streams.map((stream: any) => Boolean(stream.before)), [false, false]);
});
