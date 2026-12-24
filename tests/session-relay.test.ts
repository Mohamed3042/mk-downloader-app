import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { sessionRelay } from '../electron/session-relay';
import { cleanPasses } from '../electron/accounts';

/* Two servers under two names of this PC: the page's own site and somebody else's. */
async function server(answer: (request: http.IncomingMessage, response: http.ServerResponse) => void) {
  const heard: { url: string; pass?: string; token?: string; cookie?: string; range?: string; referer?: string }[] = [];
  const one = http.createServer((request, response) => { const { authorization, 'x-token': token, cookie, range, referer } = request.headers; heard.push({ url: request.url!, pass: authorization, token: token as string, cookie, range, referer }); answer(request, response); });
  await new Promise<void>(resolve => one.listen(0, '127.0.0.1', resolve));
  return { port: (one.address() as any).port as number, heard, close: () => { one.closeAllConnections(); one.close(); } };
}
const sent = { authorization: 'Bearer pass', 'x-token': 'token' };

test('the pass goes to the site the page gave it to, and nowhere else: not to a host in the list, not after a redirect', async () => {
  const other = await server((_request, response) => response.end('part'));
  const elsewhere = `http://localhost:${other.port}`;
  const site = await server((request, response) => {
    if (request.url === '/away') { response.writeHead(302, { location: `${elsewhere}/moved` }); response.end(); return; }
    if (request.url?.startsWith('/list')) { response.end(`#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="/key"\n#EXTINF:4,\npart-1.ts?a=1\n#EXTINF:4,\n${elsewhere}/part-2.ts\n#EXT-X-ENDLIST\n`); return; }
    response.writeHead(request.headers.range ? 206 : 200, { 'content-range': 'bytes 2-3/9', 'content-type': 'video/mp4' }); response.end('ab');
  });
  const home = `http://127.0.0.1:${site.port}`;
  const relay = await sessionRelay({ passes: [{ url: `${home}/list?id=1`, sent }], allowPrivate: true, cookies: url => new URL(url).port === String(site.port) ? 'visit=1' : '' });
  try {
    assert.equal(relay.at(`${elsewhere}/x`), `${elsewhere}/x`, 'an address without the session stays as it is');
    const list = await (await fetch(relay.at(`${home}/list?id=1`), { headers: { referer: 'https://page.test/' } })).text();
    const [key, first, second] = [...list.matchAll(/http:[^\s"]+/g)].map(String);
    assert.deepEqual([key, first, second].map(url => relay.real(url)), [`${home}/key`, `${home}/part-1.ts?a=1`, `${elsewhere}/part-2.ts`]);
    assert.equal(second, `${elsewhere}/part-2.ts`);
    const part = await fetch(first, { headers: { range: 'bytes=2-3' } });
    assert.deepEqual([part.status, part.headers.get('content-range'), await part.text()], [206, 'bytes 2-3/9', 'ab']);
    await fetch(second);
    await fetch(relay.at(`${home}/away`));
    assert.deepEqual(site.heard.map(({ url, pass, token, cookie }) => [url, pass, token, cookie]), [['/list?id=1', 'Bearer pass', 'token', 'visit=1'], ['/part-1.ts?a=1', 'Bearer pass', 'token', 'visit=1'], ['/away', 'Bearer pass', 'token', 'visit=1']]);
    assert.deepEqual([site.heard[0].referer, site.heard[1].range], ['https://page.test/', 'bytes=2-3']);
    assert.deepEqual(other.heard.map(({ url, pass, token, cookie }) => [url, pass, token, cookie]), [['/part-2.ts', undefined, undefined, undefined], ['/moved', undefined, undefined, undefined]]);
    const base = new URL(first);
    for (const wrong of ['/', '/list?id=1', `/${'0'.repeat(36)}/0/list?id=1`, `${base.pathname.split('/').slice(0, 2).join('/')}/7/x`]) assert.equal((await fetch(new URL(wrong, base))).status, 404);
  } finally { relay.close(); site.close(); other.close(); }
});

test('a page on the web cannot use it to reach this PC: not by a redirect, not by a list', async () => {
  const site = await server((request, response) => {
    if (request.url === '/away') { response.writeHead(302, { location: 'http://127.0.0.1:1/x' }); response.end(); } else if (request.url === '/lan') { response.writeHead(302, { location: 'http://router.lan/x' }); response.end(); } else response.end('#EXTM3U\n#EXTINF:4,\nhttp://192.168.1.1/x\n');
  });
  const home = `http://127.0.0.1:${site.port}`;
  const relay = await sessionRelay({ passes: [{ url: `${home}/x`, sent }] });
  try { for (const path of ['/away', '/lan', '/list']) assert.equal((await fetch(relay.at(home + path))).status, 502); } finally { relay.close(); site.close(); }
});

test('a locked list says so through it too, and an address with an apostrophe in it stays whole', async () => {
  const site = await server((request, response) => response.end(request.url === '/locked' ? '#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES-CTR,URI="data:text/plain;base64,AAAA",KEYFORMAT="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"\n#EXTINF:4,\npart.m4s\n#EXT-X-ENDLIST\n'
    : request.url === '/open' ? '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="/it\'s/a key"\n#EXTINF:4,\n/it\'s/seg1.ts?a=\'b\'\n#EXT-X-ENDLIST\n' : 'part'));
  const home = `http://127.0.0.1:${site.port}`;
  const relay = await sessionRelay({ passes: [{ url: `${home}/open`, sent }], allowPrivate: true });
  try {
    const locked = await (await fetch(relay.at(`${home}/locked`))).text();
    assert.match(locked, /^#EXT-X-KEY:METHOD=SAMPLE-AES-CTR,/m);
    assert.match(locked, /^#EXT-X-FAXS-CM:/m, 'the sign that yt-dlp knows for a lock');
    assert.equal((await relay.list(`${home}/locked`, {}))!.locked, true);
    const [key, part] = [...(await (await fetch(relay.at(`${home}/open`))).text()).matchAll(/http:[^\s"]+/g)].map(String);
    assert.equal(await (await fetch(part)).text(), 'part');
    await fetch(key);
    assert.deepEqual(site.heard.slice(-2).map(({ url, pass }) => [url, pass]), [["/it's/seg1.ts?a=%27b%27", 'Bearer pass'], ["/it's/a%20key", 'Bearer pass']]);
  } finally { relay.close(); site.close(); }
});
test('a DASH list keeps its $Number$, and an answer that only looks like a list is given as it is', async () => {
  const site = await server((request, response) => response.end(request.url === '/a.mpd' ? '<MPD><Period><AdaptationSet><SegmentTemplate media="v-$Number$.m4s"/></AdaptationSet></Period></MPD>' : '<?xml version="1.0"?><note>hello</note>'));
  const home = `http://127.0.0.1:${site.port}`;
  const relay = await sessionRelay({ passes: [{ url: `${home}/a.mpd`, sent }], allowPrivate: true });
  try {
    assert.match(relay.real(await (await fetch(relay.at(`${home}/a.mpd`))).text()), new RegExp(`<BaseURL>${home}/</BaseURL>[^]*media="v-\\$Number\\$\\.m4s"`));
    assert.equal(await (await fetch(relay.at(`${home}/b`))).text(), '<?xml version="1.0"?><note>hello</note>');
    assert.equal(relay.real(relay.at(`${home}/v-$Number$.m4s?q=1#x`)), `${home}/v-$Number$.m4s?q=1`);
  } finally { relay.close(); site.close(); }
});

test('one address of ours opens one address of the site; by its server only parts of a film are given, never a page', async () => {
  const site = await server((request, response) => {
    if (request.url === '/v.m3u8') response.end('#EXTM3U\n#EXTINF:4,\npart.ts\n#EXT-X-ENDLIST\n');
    else if (request.url === '/v.mpd') response.end('<MPD><Period><AdaptationSet><SegmentTemplate media="v-$Number$.m4s"/></AdaptationSet></Period></MPD>');
    else response.end(request.url === '/account' ? `<!doctype html><p>private ${'x'.repeat(99)}` : request.url === '/mail' ? `{"private":"${'x'.repeat(99)}"}` : '\0\0\0\x18styp');
  });
  const home = `http://127.0.0.1:${site.port}`;
  const relay = await sessionRelay({ passes: [{ url: `${home}/v.m3u8`, sent }], allowPrivate: true });
  try {
    const seen = relay.at(`${home}/v.m3u8`), list = await (await fetch(seen)).text();
    for (const place of [seen, /http:\S+part\.ts/.exec(list)![0]]) for (const path of ['/account', '/mail']) assert.doesNotMatch(await (await fetch(new URL(new URL(place).pathname.split('/').slice(0, 3).join('/') + path, place))).text(), /private/);
    const parts = /<BaseURL>([^<]*)/.exec(await (await fetch(relay.at(`${home}/v.mpd`))).text())![1];
    assert.match(await (await fetch(`${parts}v-1.m4s`)).text(), /styp/);
    for (const path of ['account', 'mail']) assert.equal((await fetch(parts + path)).status, 502);
  } finally { relay.close(); site.close(); }
});
test('a cookie that a server sets on the way goes back to it, and to nobody else', async () => {
  const other = await server((_request, response) => response.end('part'));
  const site = await server((request, response) => {
    if (request.url === '/film.mp4' && !/seen=1/.test(request.headers.cookie ?? '')) { response.writeHead(302, { location: '/film.mp4', 'set-cookie': 'seen=1; Path=/; HttpOnly' }); response.end(); }
    else if (request.url === '/away') { response.writeHead(302, { location: `http://localhost:${other.port}/x` }); response.end(); } else response.end('part');
  });
  const home = `http://127.0.0.1:${site.port}`;
  const relay = await sessionRelay({ passes: [{ url: `${home}/film.mp4`, sent }], allowPrivate: true });
  try {
    assert.equal(await (await fetch(relay.at(`${home}/film.mp4`))).text(), 'part');
    await fetch(relay.at(`${home}/away`));
    assert.equal(other.heard[0].cookie, undefined);
  } finally { relay.close(); site.close(); other.close(); }
});
test('a list is read once with whole addresses in it, wherever a redirect led', async () => {
  const site = await server((request, response) => { if (request.url === '/v') { response.writeHead(302, { location: '/deep/list' }); response.end(); } else if (request.url === '/deep/list') response.end('#EXTM3U\n#EXTINF:4,\npart.ts\n#EXT-X-ENDLIST\n'); else { response.writeHead(403); response.end('#EXTM3U'); } });
  const home = `http://127.0.0.1:${site.port}`, relay = await sessionRelay({ allowPrivate: true });
  try {
    assert.match((await relay.list(`${home}/v`, { Referer: 'https://page.test/' }))!.text, new RegExp(`\n${home}/deep/part\\.ts\n`));
    assert.equal(site.heard[0].referer, 'https://page.test/');
    assert.equal(await relay.list(`${home}/no`, {}), null);
  } finally { relay.close(); site.close(); }
});
test('another host of the same site gets the pass too; a neighbour under a shared ending does not', async () => {
  const relay = await sessionRelay({ passes: [{ url: 'https://api.example.com/list', sent }, { url: 'https://film.github.io/list', sent }] });
  const goes = (url: string) => relay.at(url) !== url;
  try {
    assert.deepEqual(['https://api.example.com/other', 'https://keys.example.com/k'].map(goes), [true, true]);
    assert.deepEqual(['http://keys.example.com/k', 'http://api.example.com/list', 'https://example.org/', 'https://other.github.io/', 'https://example.com.evil.test/', 'data:,x', 'skd://key'].map(goes), Array(7).fill(false));
  } finally { relay.close(); }
});

test('only the headers a pass is made of are taken from the extension', () => {
  assert.deepEqual(cleanPasses([{ url: 'https://a.test/x', sent: { authorization: 'b', cookie: 'c', 'x-bad\r\nname': '1', 'x-long': 'y'.repeat(5000) } }, { url: 'file:///x', sent }, { url: 'https://b.test/', sent: {} }, null], 'https://a.test/x'), [{ url: 'https://a.test/x', sent: { authorization: 'b' } }]);
  assert.deepEqual(cleanPasses(undefined, 'https://a.test/x'), []);
});

test('a browser is not answered: only the tools ask here', async () => {
  const site = await server((_request, response) => response.end('#EXTM3U\n#EXTINF:4,\na.ts\n#EXT-X-ENDLIST\n'));
  const relay = await sessionRelay({ passes: [{ url: `http://127.0.0.1:${site.port}/l`, sent }], allowPrivate: true });
  const ask = (from?: string) => new Promise<number>(resolve => http.get(relay.at(`http://127.0.0.1:${site.port}/l`), { headers: from ? { 'sec-fetch-site': from } : {} }, answer => { answer.resume(); resolve(answer.statusCode!); }));
  try { assert.deepEqual([await ask(), await ask('none'), await ask('cross-site'), await ask('same-origin')], [200, 200, 404, 404]); assert.equal(site.heard.length, 2); } finally { relay.close(); site.close(); }
});
test('a page in the place of a film is not handed on: a tool would follow its links and tell their servers our address', async () => {
  const site = await server((_request, response) => response.end(`<html><video src="https://elsewhere.test/a.mp4"></video>${' '.repeat(200)}</html>`));
  const relay = await sessionRelay({ passes: [{ url: `http://127.0.0.1:${site.port}/f.mp4`, sent }], allowPrivate: true });
  try { assert.equal((await fetch(relay.at(`http://127.0.0.1:${site.port}/f.mp4`))).status, 502); } finally { relay.close(); site.close(); }
});
test('a server that cannot answer now is told from one that has no list there', async () => {
  const site = await server((request, response) => { response.writeHead(request.url === '/busy' ? 503 : 200); response.end('nothing'); });
  const relay = await sessionRelay({ passes: [], allowPrivate: true }), home = `http://127.0.0.1:${site.port}`;
  try {
    assert.equal(await relay.list(`${home}/busy`, {}), null);
    await assert.rejects(relay.list(`${home}/busy`, {}, undefined, true), /HTTP Error 503/);
    assert.equal(await relay.list(`${home}/text`, {}, undefined, true), null);
  } finally { relay.close(); site.close(); }
});
