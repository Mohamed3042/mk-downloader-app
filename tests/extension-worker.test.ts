import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PAGE, worker } from './extension-rig';

const FILM = 'https://api.page.test/film.m3u8';
const LIST = '#EXTM3U\n#EXTINF:4,\nx.ts\n#EXT-X-ENDLIST\n';

const cookie = (name: string, url: string, sameSite: string) => ({ name, value: '1', domain: new URL(url).hostname, hostOnly: true, path: '/', sameSite });
const names = (jar: string | undefined) => (jar ?? '').split('\n').slice(1).filter(Boolean).map(line => line.split('\t')[5]);
const sessionFirst = (_path: string, body: any) => body.cookies === undefined ? { ok: false, code: 'needs-session' } : { ok: true, done: true, items: [], inspectId: 'i' };

test('only the frame whose request the browser saw gives the words of that address, so an advert cannot swap the film\'s list', async () => {
  const one = await worker({ answer: sessionFirst, frames: { 0: { film: LIST }, 7: { advert: LIST.replace('x.ts', 'https://evil.test/x.ts') } } });
  await one.request(FILM, { Referer: PAGE, Authorization: 'Bearer pass' });
  await one.heard({ url: FILM, list: 'film' });
  await one.heard({ url: FILM, list: 'advert' }, 7);
  await one.inspect();
  assert.deepEqual(one.asked.at(-1)!.body.streams, [{ url: FILM, kind: 'hls', referer: PAGE, text: LIST, frame: 0, sent: { authorization: 'Bearer pass' } }]);
});

test('nor by speaking first, by saying that the address moved, or by asking for it too', async () => {
  const evil = LIST.replace('x.ts', 'https://evil.test/x.ts'), pass = { Authorization: 'Bearer pass' };
  const after = async (...steps: ((one: Awaited<ReturnType<typeof worker>>) => Promise<any>)[]) => {
    const one = await worker({ answer: sessionFirst, frames: { 0: { film: LIST }, 7: { advert: evil } } });
    for (const step of steps) await step(one);
    await one.inspect();
    return one.asked.at(-1)!.body.streams.map((stream: any) => [stream.url, stream.text === LIST ? 'film' : stream.text, Boolean(stream.sent)]);
  };
  const page = [(one: any) => one.request(FILM, pass), (one: any) => one.heard({ url: FILM, list: 'film' })];
  assert.deepEqual(await after(one => one.heard({ url: FILM, list: 'advert' }, 7), page[0]), [[FILM, undefined, true]], 'its words go when the page is seen to ask');
  assert.deepEqual((await after(...page, one => one.heard({ url: `${FILM}?x`, was: FILM, list: 'advert' }, 7)))[0], [FILM, 'film', true]);
  assert.deepEqual(await after(...page, one => one.request(FILM, {}, { frameId: 7 }), one => one.heard({ url: FILM, list: 'advert' }, 7), page[1]), [[FILM, 'film', true]]);
  assert.deepEqual(await after(one => one.request(FILM, {}, { frameId: 7 }), one => one.heard({ url: FILM, list: 'advert' }, 7), ...page), [[FILM, 'film', true]]);
});

test('a page full of films sends them in its own order, the watched one first', async () => {
  const one = await worker({ answer: () => ({ ok: true, done: true, items: [], inspectId: 'i', jobs: [] }) });
  const film = (name: string, extra = {}) => ({ src: `https://cdn.test/${name}.mp4`, qualifies: true, large: true, w: 300, h: 170, len: 9, seen: true, ...extra });
  await one.say({ type: 'report', pageUrl: PAGE, loadId: 'l', elements: [...Array.from({ length: 20 }, (_, index) => film(`card-${index}`)), film('film', { playing: true, w: 900, h: 500 })] });
  await one.inspect();
  assert.deepEqual(one.asked.at(-1)!.body.streams.slice(0, 4).map((stream: any) => stream.url.slice(17)), ['film.mp4', 'card-0.mp4', 'card-1.mp4', 'card-2.mp4']);
});

test('cookies of another site are read only for an address the browser itself asked for, and only those it sends there', async () => {
  const bank = 'https://bank.test/transfer?to=me';
  const cookies = (url: string) => ['strict', 'lax', 'no_restriction'].map(kind => cookie(`${kind}-${new URL(url).hostname}`, url, kind));
  const named = await worker({ answer: sessionFirst, cookies });
  await named.heard({ url: bank });
  await named.inspect();
  assert.deepEqual(named.jars.map(url => new URL(url).hostname), ['page.test'], 'a page cannot have an address visited in the person\'s name');
  const across = await worker({ answer: sessionFirst, cookies });
  await across.request(FILM, { 'Sec-Fetch-Site': 'cross-site' });
  await across.inspect();
  assert.deepEqual(names(across.asked.at(-1)!.body.cookies), ['strict-page.test', 'lax-page.test', 'no_restriction-page.test', 'no_restriction-api.page.test']);
  const near = await worker({ answer: sessionFirst, cookies });
  await near.request(FILM, { 'Sec-Fetch-Site': 'same-site' });
  await near.inspect();
  assert.equal(names(near.asked.at(-1)!.body.cookies).length, 6);
  const frame = await worker({ answer: sessionFirst, cookies });
  await frame.request('https://bank.test/clip.m3u8', { 'Sec-Fetch-Site': 'same-origin' }, { frameId: 7, initiator: 'https://bank.test' });
  await frame.inspect();
  assert.deepEqual(names(frame.asked.at(-1)!.body.cookies).filter(name => name.endsWith('bank.test')), ['no_restriction-bank.test'], 'a frame of another site that reads its own list: the browser keeps the strict and lax ones back there too');
});

test('a frame with a very long list does not stop the check of the page: the page\'s own list goes first, and all of it fits', async () => {
  const one = await worker({ answer: () => ({ ok: true, done: true, items: [], inspectId: 'i' }), frames: { 0: { film: LIST }, 7: { advert: `#EXTM3U\n${'"'.repeat(1_400_000)}` }, 8: { other: `#EXTM3U\n#${'x'.repeat(600_000)}` } } });
  await one.heard({ url: 'mk-list:a', list: 'advert' }, 7);
  await one.heard({ url: 'mk-list:b', list: 'other' }, 8);
  await one.heard({ url: FILM, list: 'film' });
  await one.inspect();
  const { body } = one.asked.at(-1)!;
  assert.ok(Buffer.byteLength(JSON.stringify(body)) < 2_000_000);
  assert.deepEqual(body.streams.map((stream: any) => [stream.url, stream.text?.length]).sort(), [[FILM, LIST.length], ['mk-list:b', 600_009]]);
});

test('every pass of the page goes with its own address when a stream of that page is saved, and none with anything else', async () => {
  const one = await worker({ answer: (path, body) => path === '/v1/download' && body.cookies === undefined ? { ok: false, code: 'needs-session' } : { ok: true, jobId: 'j', jobs: [] } });
  await one.request(FILM, { Authorization: 'Bearer pass' });
  await one.request('https://keys.page.test/v.m3u8', { 'X-Token': 't' });
  await one.say({ type: 'download', request: { url: FILM, format: 'mp4', quality: 720 } });
  assert.deepEqual(one.asked.at(-1)!.body.sent, [{ url: FILM, sent: { authorization: 'Bearer pass' } }, { url: 'https://keys.page.test/v.m3u8', sent: { 'x-token': 't' } }]);
  await one.say({ type: 'download', request: { url: 'https://other.test/clip', format: 'mp4', quality: 720 } });
  assert.equal(one.asked.at(-1)!.body.sent, undefined);
});

test('the app learns which frame asked for each stream and holds each player', async () => {
  const one = await worker({ answer: () => ({ ok: true, done: true, items: [], inspectId: 'i', jobs: [] }) });
  await one.request(FILM);
  await one.request('https://ads.test/spot.m3u8', {}, { frameId: 7 });
  await one.request('https://api.page.test/worker.m3u8', {}, { tabId: -1, frameId: -1, initiator: 'https://page.test' });
  await one.say({ type: 'report', pageUrl: PAGE, loadId: 'l', elements: [{ src: 'https://cdn.test/a.mp4', qualifies: true, large: true, w: 300, h: 170, len: 9, seen: true }] });
  await one.inspect();
  const { streams, players } = one.asked.at(-1)!.body;
  const frames = Object.fromEntries(streams.map(({ url, frame }: any) => [url, frame]));
  assert.deepEqual([frames[FILM], frames['https://ads.test/spot.m3u8'], frames['https://cdn.test/a.mp4']], [0, 7, 0]);
  assert.equal(frames['https://api.page.test/worker.m3u8'], 0);
  assert.deepEqual(players.map((player: any) => player.frame), [0]);
});

test('what a page sends away, or gets nothing for, is no hint of a film', async () => {
  const one = await worker({ answer: () => ({ ok: true, inspectId: 'i' }) });
  await one.say({ type: 'worker' }, 0);
  const plain = { 'content-type': 'text/plain' };
  for (let number = 0; number < 6; number += 1) await one.request(`https://stats.test/collect?e=${number}`, {}, { status: 204, answered: plain });
  await one.request('https://stats.test/sent', {}, { method: 'POST', answered: plain });
  await one.request('https://stats.test/empty', {}, { answered: { ...plain, 'content-length': '0' } });
  await one.request('https://api.page.test/v1/play?id=7', { Referer: 'https://page.test/' }, { answered: { ...plain, 'content-length': '900' } });
  await one.request('https://api.page.test/v1/piece?id=7', { Referer: 'https://page.test/' }, { status: 206, answered: plain });
  await one.inspect();
  assert.deepEqual(one.asked.at(-1)!.body.streams.map(({ url, kind, referer }: any) => [url, kind, referer]), [['https://api.page.test/v1/play?id=7', 'maybe', 'https://page.test/'], ['https://api.page.test/v1/piece?id=7', 'maybe', 'https://page.test/']]);
});

test('another site never learns the page\'s full address from us: the browser\'s own word counts, else its rule', async () => {
  const told = async (act: (one: Awaited<ReturnType<typeof worker>>) => Promise<any>, url = 'https://cdn.test/film.m3u8') => {
    const one = await worker({ answer: (path, body) => path === '/v1/jobs' ? { ok: true, jobs: [{ jobId: 'j', status: 'error', code: 'needs-session', url: body.url }] } : { ok: true, inspectId: 'i', jobId: 'j' }, frames: { 0: { film: LIST } } });
    await act(one);
    await one.inspect();
    const stream = one.asked.at(-1)!.body.streams.find((stream: any) => stream.url === url);
    await one.say({ type: 'download', request: { url, format: 'mp4', quality: 720 } });
    const saved = one.asked.at(-1)!.body.referer;
    await one.say({ type: 'job', action: 'retry' });
    assert.equal(one.asked.filter(({ path }) => path === '/v1/job').at(-1)!.body.referer, saved, 'a retry says what the first try said');
    assert.equal(saved, stream.referer);
    return stream.referer;
  };
  const CDN = 'https://cdn.test/film.m3u8', deep = 'https://page.test/watch?id=secret';
  assert.equal(await told(one => one.request(CDN, { Referer: 'https://page.test/' })), 'https://page.test/');
  assert.equal(await told(one => one.request(CDN, { Referer: deep })), deep, 'a page may tell more itself');
  assert.equal(await told(one => one.request(CDN)), '', 'the browser sent none, so neither do we');
  assert.equal(await told(async one => { await one.request(CDN); await one.heard({ url: CDN, list: 'film', referer: deep }); }), '');
  assert.equal(await told(async one => { await one.heard({ url: CDN, list: 'film', referer: deep }); await one.request(CDN); }), '');
  assert.equal(await told(one => one.heard({ url: CDN, list: 'film', referer: `${deep}#top` })), 'https://page.test/', 'heard in the page only');
  assert.equal(await told(one => one.heard({ url: CDN, list: 'film', referer: deep, bare: true })), '');
  assert.equal(await told(one => one.heard({ url: 'https://page.test/film.m3u8', list: 'film', referer: `${deep}#top` }), 'https://page.test/film.m3u8'), deep, 'its own server');
  assert.equal(await told(one => one.heard({ url: 'http://cdn.test/film.m3u8', list: 'film' }), 'http://cdn.test/film.m3u8'), '', 'nothing from https to http');
  const player = (extra: any = {}) => ({ type: 'report', pageUrl: PAGE, loadId: 'l', elements: [{ src: 'https://cdn.test/a.mp4', qualifies: true, large: true, w: 300, h: 170, len: 9, seen: true }], ...extra });
  assert.equal(await told(one => one.say(player({ frameUrl: deep })), 'https://cdn.test/a.mp4'), 'https://page.test/');
  assert.equal(await told(one => one.say(player({ frameUrl: deep, bare: true })), 'https://cdn.test/a.mp4'), '');
  const frame = 'https://player.test/embed/7';
  assert.equal(await told(one => one.say({ type: 'report', elements: [], frameUrl: frame, embed: { url: frame, canonical: frame, site: 'Player' } }, 3), frame), 'https://page.test/');
});

test('a list without an address of its own carries the page it was read on, for its name, and never as a referer', async () => {
  const one = await worker({ answer: () => ({ ok: true, inspectId: 'i' }), frames: { 5: { film: LIST } } });
  await one.heard({ url: 'mk-list:1', list: 'film', referer: 'https://player.test/embed/7' }, 5);
  await one.inspect();
  assert.deepEqual(one.asked.at(-1)!.body.streams.map(({ url, page, referer }: any) => [url, page, referer]), [['mk-list:1', 'https://player.test/embed/7', 'https://player.test/']]);
});

test('Download before the check has ended waits when the page has a picture and a sound of their own', async () => {
  const start = async (...streams: any[]) => {
    const one = await worker({ answer: () => ({ ok: true, jobId: 'j', jobs: [] }) });
    for (const stream of streams) await one.heard(stream);
    const reply = await one.say({ type: 'download', request: { format: 'mp4', quality: 720 } });
    return [reply.code ?? 'saved', one.asked.filter(({ path }) => path === '/v1/download').map(({ body }) => body.url)];
  };
  const picture = { url: 'https://cdn.test/v', kind: 'file', track: 'video/mp4', fed: true }, sound = { url: 'https://cdn.test/a', kind: 'file', track: 'audio/mp4', fed: true };
  assert.deepEqual(await start(picture, sound), ['check-again', []]);
  assert.deepEqual(await start(picture), ['check-again', []], 'the sound may come a moment later');
  assert.deepEqual(await start({ url: 'https://cdn.test/v', kind: 'file' }, { url: 'https://cdn.test/a', kind: 'file' }), ['check-again', []]);
  assert.deepEqual(await start({ url: 'mk-list:1', kind: 'hls', list: 'film' }), ['check-again', []], 'only the page has this list');
  assert.deepEqual(await start({ url: FILM, kind: 'hls' }), ['saved', [FILM]]);
  assert.deepEqual(await start({ url: 'https://cdn.test/film.mp4', kind: 'file' }), ['saved', ['https://cdn.test/film.mp4']]);
});

test('a check that failed does not stand in the way of a plain film, only of a film in halves', async () => {
  let code = 'failed';
  const after = async (...streams: any[]) => {
    const one = await worker({ answer: path => path === '/v1/inspect' ? { ok: false, code, error: 'This took too long.' } : { ok: true, jobId: 'j', jobs: [] } });
    for (const stream of streams) await one.heard(stream);
    await one.inspect();
    return (await one.say({ type: 'download', request: { format: 'mp4', quality: 720 } })).code ?? one.asked.at(-1)!.body.url;
  };
  assert.equal(await after({ url: 'https://cdn.test/film.mp4', kind: 'file' }, { url: 'https://cdn.test/trailer.mp4', kind: 'file' }), 'https://cdn.test/film.mp4');
  assert.equal(await after({ url: 'https://cdn.test/v', kind: 'file', track: 'video/mp4', fed: true }, { url: 'https://cdn.test/a', kind: 'file', track: 'audio/mp4', fed: true }), 'check-again');
  for (code of ['busy', 'not-ready']) assert.equal(await after({ url: 'https://cdn.test/v.mp4', kind: 'file' }, { url: 'https://cdn.test/a.mp4', kind: 'file' }), 'check-again', 'the app had no time: nothing was checked');
});

test('a retry says the referer that the app told of the download', async () => {
  const one = await worker({ answer: path => path === '/v1/jobs' ? { ok: true, jobs: [{ jobId: 'j', status: 'paused', url: FILM }] } : { ok: true, inspectId: 'i', jobId: 'j', ...(path === '/v1/download' ? { referer: 'https://player.test/' } : {}) } });
  await one.say({ type: 'download', request: { url: 'https://moved.test/film', ref: 'r', format: 'mp4', quality: 720 } });
  await one.say({ type: 'job', action: 'retry' });
  assert.equal(one.asked.filter(({ path }) => path === '/v1/job').at(-1)!.body.referer, 'https://player.test/');
});

test('a page that is loaded anew while its check starts is not checked for the panel that is gone', async () => {
  let starts = 0;
  const one = await worker({ answer: async path => { if (path === '/v1/inspect') { starts += 1; await new Promise(resolve => setTimeout(resolve, 30)); } return { ok: true, inspectId: 'i', jobs: [] }; } });
  await one.heard({ url: FILM });
  const check = one.inspect();
  await new Promise(resolve => setTimeout(resolve, 10));
  await one.say({ type: 'boot', pageUrl: PAGE, loadId: 'm' });
  await check;
  assert.equal(starts, 1);
});

test('a list that a frame made itself is saved with the referer it was checked with', async () => {
  for (const [frame, bare, told] of [['https://player.test/embed/7', true, ''], ['https://player.test/embed/7', false, 'https://player.test/'], [PAGE, true, ''], [PAGE, false, 'https://page.test/']] as const) {
    const one = await worker({ answer: path => path === '/v1/jobs' ? { ok: true, jobs: [{ jobId: 'j', status: 'error', code: 'needs-session', url: frame }] } : { ok: true, inspectId: 'i', jobId: 'j' }, frames: { 5: { film: LIST } } });
    await one.say({ type: 'report', elements: [{ src: '', qualifies: true, large: true, w: 900, h: 500, len: 90, seen: true }], frameUrl: frame, ...(bare ? { bare } : {}) }, 5);
    await one.heard({ url: 'mk-list:1', list: 'film', referer: frame, ...(bare ? { bare } : {}) }, 5);
    await one.inspect();
    const stream = one.asked.at(-1)!.body.streams[0];
    await one.say({ type: 'download', request: { url: stream.page, ref: 'r', format: 'mp4', quality: 720 } });
    assert.deepEqual([stream.referer, one.asked.at(-1)!.body.referer], [told, told], `${frame} ${bare}`);
  }
});

test('when the app no longer knows a check, the page is checked again', async () => {
  let known = 'first';
  const item = () => ({ key: 'k', ref: known, url: 'https://cdn.test/v' });
  const one = await worker({ answer: (path, body) => path === '/v1/inspect' ? { ok: true, inspectId: known } : path === '/v1/inspect/result' ? { ok: true, done: true, items: [item()] } : path === '/v1/download' ? body.ref === known ? { ok: true, jobId: 'j' } : { ok: false, code: 'check-again', error: 'Check this link again before downloading.' } : { ok: true, jobs: [] } });
  await one.heard({ url: 'https://cdn.test/v', kind: 'file' });
  await one.inspect();
  assert.equal((await one.say({ type: 'inspect-poll' })).items[0].ref, 'first');
  known = 'second';
  assert.equal((await one.say({ type: 'download', request: { url: 'https://cdn.test/v', ref: 'first', format: 'mp4', quality: 720 } })).code, 'check-again');
  assert.equal((await one.inspect()).done, false, 'the old answer is not given once more');
  assert.equal((await one.say({ type: 'inspect-poll' })).items[0].ref, 'second');
  assert.equal((await one.say({ type: 'download', request: { url: 'https://cdn.test/v', ref: 'second', format: 'mp4', quality: 720 } })).ok, true);
});

test('what a frame says that the opened page wrote itself counts, though the page has the word for adverts in its address', async () => {
  const one = await worker({ answer: () => ({ ok: true, inspectId: 'i' }) });
  await one.say({ type: 'boot', pageUrl: 'https://page.test/ads/watch', loadId: 'm' });
  await one.say({ type: 'heard', stream: { url: 'https://cdn.test/f.m3u8', kind: 'hls', referer: 'https://page.test/ads/watch' } }, 4);
  await one.say({ type: 'heard', stream: { url: 'https://cdn.test/advert.m3u8', kind: 'hls', referer: 'https://other.test/ads/frame' } }, 5);
  await one.inspect();
  assert.deepEqual(one.asked.at(-1)!.body.streams.map(({ url }: any) => url), ['https://cdn.test/f.m3u8']);
});
